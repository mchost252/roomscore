const { prisma } = require('../config/database');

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
    select: { streak: true, longestStreak: true, lastStreakDate: true },
  });

  if (!existing) return null;

  const lastActivityDate = existing.lastStreakDate
    ? getLocalDayKey(existing.lastStreakDate, timezone)
    : null;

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

  return {
    changed: true,
    streak,
    longestStreak,
    lastStreakDate: timestamp,
    activityDate,
  };
}

module.exports = {
  getLocalDayKey,
  recordDailyActivity,
  shiftDayKey,
};
