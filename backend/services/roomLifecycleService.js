const cron = require('node-cron');
const { prisma } = require('../config/database');
const { getIO } = require('../socket/io');
const logger = require('../utils/logger');
const NotificationService = require('./notificationService');

const DAY_MS = 24 * 60 * 60 * 1000;
const GRACE_DAYS = 3;
// Owners get one reminder as the room crosses each of these marks. The
// occurrence key keeps a single notification per mark per expiry date, so the
// five-minute sweep cannot spam anyone.
const WARNING_THRESHOLDS_DAYS = [7, 3, 1];

function rolloverDurationMs(room) {
  const duration = new Date(room.endDate).getTime() - new Date(room.startDate).getTime();
  return Math.min(30 * DAY_MS, Math.max(7 * DAY_MS, Number.isFinite(duration) ? duration : 30 * DAY_MS));
}

async function notifyManagers(room, title, message, occurrence) {
  const managerIds = [...new Set([
    room.ownerId,
    ...(room.members || []).filter(member => member.role === 'admin' && member.status === 'active').map(member => member.userId),
  ])];
  await Promise.allSettled(managerIds.map(recipientId => NotificationService.createNotification({
    recipientId,
    type: 'system',
    title,
    message,
    roomId: room.id,
    entityId: room.id,
    occurrence,
    data: { roomId: room.id, roomName: room.name, lifecycle: true },
  })));
}

async function runRoomLifecycleSweep(now = new Date()) {
  const warningLimit = new Date(now.getTime() + WARNING_THRESHOLDS_DAYS[0] * DAY_MS);
  const warningRooms = await prisma.room.findMany({
    where: {
      isActive: true,
      status: 'active',
      endDate: { gt: now, lte: warningLimit },
    },
    include: { members: { select: { userId: true, role: true, status: true } } },
  });
  let warned = 0;
  for (const room of warningRooms) {
    const endDate = new Date(room.endDate);
    const daysLeft = Math.max(1, Math.ceil((endDate.getTime() - now.getTime()) / DAY_MS));
    const threshold = WARNING_THRESHOLDS_DAYS.find(days => daysLeft <= days);
    if (!threshold) continue;
    await notifyManagers(
      room,
      `${room.name} ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`,
      'Renew now to keep tasks, progress, members and settings. The room freezes when it ends.',
      `warning:${threshold}:${endDate.toISOString().slice(0, 10)}`,
    );
    warned += 1;
  }

  const expiring = await prisma.room.findMany({
    where: { isActive: true, status: 'active', endDate: { lte: now } },
    include: { members: { select: { userId: true, role: true, status: true } } },
  });
  for (const room of expiring) {
    if (room.autoRollover) {
      const nextEnd = new Date(now.getTime() + rolloverDurationMs(room));
      const updated = await prisma.room.update({
        where: { id: room.id },
        data: { startDate: now, endDate: nextEnd, status: 'active', isActive: true, freezeUntil: null },
      });
      getIO()?.to(room.id).to(`user:${room.ownerId}`).emit('room:updated', { room: updated, roomId: room.id });
      continue;
    }

    const freezeUntil = new Date(now.getTime() + GRACE_DAYS * DAY_MS);
    const updated = await prisma.room.update({
      where: { id: room.id },
      data: { status: 'frozen', isActive: false, freezeUntil },
    });
    await notifyManagers(
      room,
      `${room.name} is in rollover grace`,
      `You have ${GRACE_DAYS} days to roll over this room. Tasks, progress, members and settings are preserved.`,
      `grace:${room.endDate.toISOString().slice(0, 10)}`,
    );
    getIO()?.to(room.id).to(`user:${room.ownerId}`).emit('room:frozen', { room: updated, roomId: room.id, freezeUntil });
  }

  const ended = await prisma.room.findMany({
    where: { status: 'frozen', freezeUntil: { lte: now } },
    select: { id: true, ownerId: true },
  });
  for (const room of ended) {
    await prisma.room.update({
      where: { id: room.id },
      data: { status: 'ended', isActive: false },
    });
    getIO()?.to(room.id).to(`user:${room.ownerId}`).emit('room:expired', { roomId: room.id });
  }

  return { warned, frozen: expiring.filter(room => !room.autoRollover).length, ended: ended.length };
}

let started = false;
function startRoomLifecycleService() {
  if (started) return;
  started = true;
  void runRoomLifecycleSweep().catch(error => logger.error(`Room lifecycle startup sweep failed: ${error?.message || 'unknown error'}`));
  cron.schedule('*/5 * * * *', () => {
    runRoomLifecycleSweep().catch(error => logger.error(`Room lifecycle sweep failed: ${error?.message || 'unknown error'}`));
  });
  logger.info('Room lifecycle service started (every 5 minutes)');
}

module.exports = { GRACE_DAYS, rolloverDurationMs, runRoomLifecycleSweep, startRoomLifecycleService };
