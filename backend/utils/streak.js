const { prisma } = require('../config/database');
const logger = require('./logger');

const STREAK_MILESTONES = new Set([3, 7, 14, 30, 60, 100]);

function getLocalDayKey(date, timezone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  } catch (_) {
    return date.toISOString().slice(0, 10);
  }
}

function shiftDayKey(dayKey, amount) {
  const [year, month, day] = dayKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

async function recordDailyActivity({ userId, timezone = 'UTC', occurredAt = new Date() }) {
  if (!userId) return null;

  const timestamp = occurredAt instanceof Date && !Number.isNaN(occurredAt.getTime())
    ? occurredAt
    : new Date();
  const activityDate = getLocalDayKey(timestamp, timezone);
  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: { username: true, streak: true, longestStreak: true, lastStreakDate: true },
  });

  if (!existing) return null;

  const lastActivityDate = existing.lastStreakDate
    ? getLocalDayKey(existing.lastStreakDate, timezone)
    : null;

  if (lastActivityDate && activityDate < lastActivityDate) {
    return {
      changed: false,
      streak: existing.streak || 0,
      longestStreak: existing.longestStreak || 0,
      lastStreakDate: existing.lastStreakDate,
      activityDate,
    };
  }

  if (lastActivityDate === activityDate) {
    return {
      changed: false,
      streak: existing.streak || 0,
      longestStreak: existing.longestStreak || 0,
      lastStreakDate: existing.lastStreakDate,
      activityDate,
    };
  }

  const streak = lastActivityDate === shiftDayKey(activityDate, -1)
    ? (existing.streak || 0) + 1
    : 1;
  const longestStreak = Math.max(existing.longestStreak || 0, streak);
  const updated = await prisma.user.updateMany({
    where: {
      id: userId,
      lastStreakDate: existing.lastStreakDate,
    },
    data: {
      streak,
      longestStreak,
      lastStreakDate: timestamp,
      lastActive: timestamp,
    },
  });

  if (updated.count === 0) {
    const current = await prisma.user.findUnique({
      where: { id: userId },
      select: { streak: true, longestStreak: true, lastStreakDate: true },
    });
    return {
      changed: false,
      streak: current?.streak || 0,
      longestStreak: current?.longestStreak || 0,
      lastStreakDate: current?.lastStreakDate || null,
      activityDate,
    };
  }

  if (STREAK_MILESTONES.has(streak)) {
    const PushNotificationService = require('../services/pushNotificationService');
    PushNotificationService.notifyStreakMilestone(userId, existing.username, streak)
      .catch(() => logger.warn('Streak milestone push failed'));
  }

  return {
    changed: true,
    streak,
    longestStreak,
    lastStreakDate: timestamp,
    activityDate,
  };
}

/**
 * Derives what a client should display from the stored streak fields.
 *
 * `streak` in the database only changes when activity is recorded, so a user
 * who goes quiet keeps their old number forever. A streak is still alive when
 * the last activity was today or yesterday in the user's timezone; anything
 * older has lapsed and reads as 0 until the next activity restarts it.
 *
 * `checkedInToday` is undefined, not false, when `lastStreakDate` was never
 * loaded, so a caller that did not select the field cannot report a wrong "no".
 */
function getStreakStatus({ streak, timezone, lastStreakDate }, now = new Date()) {
  const stored = streak || 0;
  if (lastStreakDate === undefined) return { streak: stored, checkedInToday: undefined };

  const last = lastStreakDate ? new Date(lastStreakDate) : null;
  if (!last || Number.isNaN(last.getTime())) return { streak: 0, checkedInToday: false };

  const today = getLocalDayKey(now, timezone);
  const lastKey = getLocalDayKey(last, timezone);
  if (lastKey === today) return { streak: stored, checkedInToday: true };
  if (lastKey === shiftDayKey(today, -1)) return { streak: stored, checkedInToday: false };
  return { streak: 0, checkedInToday: false };
}

module.exports = {
  getLocalDayKey,
  getStreakStatus,
  recordDailyActivity,
  shiftDayKey,
};
