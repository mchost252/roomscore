const { prisma } = require('../config/database');

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function clientMeta(req) {
  const forwarded = req?.headers?.['x-forwarded-for'];
  const forwardedIp = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '';
  return {
    ip: (forwardedIp || req?.ip || '').slice(0, 64) || null,
    userAgent: (req?.headers?.['user-agent'] || '').slice(0, 400) || null,
  };
}

async function createSession({ userId, deviceId, deviceName, platform, ip, userAgent }) {
  return prisma.session.create({
    data: {
      userId,
      deviceId: String(deviceId || 'unknown-device').slice(0, 200),
      deviceName: deviceName ? String(deviceName).slice(0, 120) : null,
      platform: platform ? String(platform).slice(0, 40) : null,
      ip: ip ? String(ip).slice(0, 64) : null,
      userAgent: userAgent ? String(userAgent).slice(0, 400) : null,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    },
  });
}

async function revokeSession(sessionId, userId) {
  if (!sessionId) return;
  await prisma.session.updateMany({
    where: { id: sessionId, ...(userId ? { userId } : {}) },
    data: { revokedAt: new Date() },
  });
}

async function findActiveConflict(userId, deviceId) {
  if (!deviceId) return null;
  return prisma.session.findFirst({
    where: {
      userId,
      deviceId: { not: deviceId },
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { lastSeenAt: 'desc' },
    select: { id: true, deviceName: true, platform: true, lastSeenAt: true, ip: true },
  });
}

async function revokeOtherSessions(userId, keepSessionId) {
  const now = new Date();
  const result = await prisma.session.updateMany({
    where: {
      userId,
      revokedAt: null,
      expiresAt: { gt: now },
      ...(keepSessionId ? { id: { not: keepSessionId } } : {}),
    },
    data: { revokedAt: now },
  });

  // The previous device must stop receiving pushes. The new device registers
  // its own push token after login, so clearing them all is safe.
  if (result.count > 0) {
    await prisma.pushDevice.updateMany({
      where: { userId, enabled: true },
      data: { enabled: false },
    });
  }

  return result.count;
}

async function touchSession(sessionId) {
  if (!sessionId) return;
  await prisma.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { lastSeenAt: new Date() },
  }).catch(() => {});
}

module.exports = {
  SESSION_TTL_MS,
  clientMeta,
  createSession,
  revokeSession,
  findActiveConflict,
  revokeOtherSessions,
  touchSession,
};
