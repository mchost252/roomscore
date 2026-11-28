const { prisma } = require('../config/database');
const logger = require('../utils/logger');
const {
  DEFAULT_RETENTION_DAYS,
  normalizeRetentionDays,
  getLegacyRetentionCutoff,
} = require('../utils/roomRetention');

// Runs periodic cleanup of room chat messages based on per-room retention.
// Retention is enforced both at read-time (GET /rooms/:id/chat) and via cleanup.

async function runChatRetentionCleanup() {
  try {
    const now = new Date();
    const rooms = await prisma.room.findMany({
      select: { id: true, chatRetentionDays: true }
    });

    if (!rooms.length) return;

    let totalDeleted = 0;

    for (const room of rooms) {
      const days = normalizeRetentionDays(room.chatRetentionDays || DEFAULT_RETENTION_DAYS);
      const legacyCutoff = getLegacyRetentionCutoff(days, now);

      // 1. Standard Room Chat Messages
      const result = await prisma.chatMessage.deleteMany({
        where: {
          roomId: room.id,
          OR: [
            { expiresAt: { lte: now } },
            { expiresAt: null, createdAt: { lt: legacyCutoff } },
          ],
        }
      });

      // 2. Room Task Nodes (Subway Mission Logs & Proofs)
      const resultNodes = await prisma.roomTaskNode.deleteMany({
        where: {
          roomId: room.id,
          OR: [
            { expiresAt: { lte: now } },
            { expiresAt: null, createdAt: { lt: legacyCutoff } },
          ],
        }
      });

      totalDeleted += (result.count || 0) + (resultNodes.count || 0);
    }

    if (totalDeleted > 0) {
      logger.info(`Chat retention cleanup deleted ${totalDeleted} messages`);
    }
  } catch (err) {
    logger.error('Chat retention cleanup failed', { code: err?.code || 'UNKNOWN' });
  }
}

let interval = null;

function startChatRetentionCleanup() {
  if (interval) return;

  // Run once shortly after startup
  setTimeout(() => {
    void runChatRetentionCleanup();
  }, 15_000);

  // Then every 6 hours
  interval = setInterval(() => {
    void runChatRetentionCleanup();
  }, 6 * 60 * 60 * 1000);

  logger.info('Chat retention cleanup started (every 6 hours)');
}

function stopChatRetentionCleanup() {
  if (interval) {
    clearInterval(interval);
    interval = null;
  }
}

module.exports = {
  startChatRetentionCleanup,
  stopChatRetentionCleanup,
  runChatRetentionCleanup,
  MAX_RETENTION_DAYS: 5,
  MIN_RETENTION_DAYS: 1
};
