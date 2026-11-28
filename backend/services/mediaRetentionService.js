const { prisma } = require('../config/database');
const cloudinaryService = require('./cloudinaryService');
const logger = require('../utils/logger');

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const FALLBACK_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_DELETE_BATCH = 100;
const MANAGED_CHAT_PREFIX = 'krios/chat/';

function isCloudinaryMediaUrl(value) {
  return typeof value === 'string'
    && /^https:\/\/res\.cloudinary\.com\/[^/]+\/(?:image|video|raw|audio|auto)\/upload\//i.test(value);
}

function getResourceType(url) {
  return new URL(url).pathname.match(/\/(?:image|video|raw|audio|auto)\/upload\//i)?.[0]
    ?.replace(/^\/|\/upload\/$/g, '') || 'image';
}

function isManagedChatAsset(url, publicId) {
  if (!isCloudinaryMediaUrl(url) || typeof publicId !== 'string') return false;
  const configuredCloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  if (!configuredCloudName) return false;

  try {
    const cloudName = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean)[0] || '');
    const publicIdParts = publicId.split('/');
    return cloudName === configuredCloudName
      && publicId.startsWith(MANAGED_CHAT_PREFIX)
      && !publicIdParts.some(part => part === '.' || part === '..');
  } catch {
    return false;
  }
}

function invalidChatAssetError() {
  const error = new Error('Attachment must use a Krios-managed chat upload');
  error.status = 400;
  error.code = 'INVALID_CHAT_MEDIA';
  return error;
}

async function registerMessageMedia(database, {
  messageId,
  messageType,
  mediaUrl,
  mediaType,
  mediaSize,
  uploadedById,
  recipientIds,
}) {
  if (!isCloudinaryMediaUrl(mediaUrl)) return;
  const publicId = cloudinaryService.extractPublicId(mediaUrl);
  if (!publicId) throw new Error('Could not resolve Cloudinary public ID');
  if (!isManagedChatAsset(mediaUrl, publicId)) throw invalidChatAssetError();

  const now = new Date();
  const recipients = [...new Set((recipientIds || []).filter(id => id && id !== uploadedById))];
  const existing = await database.mediaFile.findUnique({
    where: { url: mediaUrl },
    select: { deletedAt: true },
  });
  if (existing?.deletedAt) {
    throw new Error('This Cloudinary asset has already been deleted');
  }

  const mediaFile = await database.mediaFile.upsert({
    where: { url: mediaUrl },
    create: {
      url: mediaUrl,
      publicId,
      resourceType: getResourceType(mediaUrl),
      mimeType: mediaType || null,
      bytes: Number.isInteger(mediaSize) ? mediaSize : null,
      refCount: 1,
      uploadedById: uploadedById || null,
      deleteAfter: recipients.length === 0 ? new Date(now.getTime() + RETENTION_MS) : null,
      fallbackDeleteAt: new Date(now.getTime() + FALLBACK_RETENTION_MS),
    },
    update: {
      refCount: { increment: 1 },
      deleteAfter: recipients.length === 0 ? new Date(now.getTime() + RETENTION_MS) : null,
      fallbackDeleteAt: new Date(now.getTime() + FALLBACK_RETENTION_MS),
    },
  });
  if (mediaFile.deletedAt) {
    throw new Error('This Cloudinary asset is being deleted');
  }

  await database.mediaDeleteQueue.deleteMany({ where: { publicId } });
  if (recipients.length > 0) {
    const receiptRows = recipients.map(userId => ({
      mediaFileId: mediaFile.id,
      messageId,
      messageType,
      userId,
    }));
    try {
      await database.mediaDeliveryReceipt.createMany({
        data: receiptRows,
        skipDuplicates: true,
      });
    } catch {
      // SQLite's Prisma connector does not support createMany.skipDuplicates.
      // The composite unique key makes upsert the equivalent idempotent fallback.
      for (const row of receiptRows) {
        await database.mediaDeliveryReceipt.upsert({
          where: {
            mediaFileId_messageId_userId: {
              mediaFileId: row.mediaFileId,
              messageId: row.messageId,
              userId: row.userId,
            },
          },
          create: row,
          update: {},
        });
      }
    }
  }
}

async function acknowledgeMediaReceived(userId, messageId) {
  const receipt = await prisma.mediaDeliveryReceipt.findFirst({
    where: { messageId, userId, downloadedAt: null },
    select: { id: true, mediaFileId: true },
  });
  if (!receipt) {
    const existing = await prisma.mediaDeliveryReceipt.findFirst({
      where: { messageId, userId },
      select: { id: true },
    });
    return Boolean(existing);
  }

  const now = new Date();
  await prisma.mediaDeliveryReceipt.updateMany({
    where: { id: receipt.id, downloadedAt: null },
    data: { downloadedAt: now },
  });
  await prisma.mediaFile.updateMany({
    where: { id: receipt.mediaFileId, deletedAt: null },
    data: { deleteAfter: new Date(now.getTime() + RETENTION_MS) },
  });
  return true;
}

async function queueExpiredMedia(now = new Date()) {
  const expired = await prisma.mediaFile.findMany({
    where: {
      deletedAt: null,
      OR: [
        {
          deleteAfter: { lte: now },
          receipts: { none: { downloadedAt: null } },
        },
        { fallbackDeleteAt: { lte: now } },
      ],
    },
    take: MAX_DELETE_BATCH,
  });

  for (const mediaFile of expired) {
    await prisma.mediaDeleteQueue.upsert({
      where: { publicId: mediaFile.publicId },
      create: {
        publicId: mediaFile.publicId,
        url: mediaFile.url,
        reason: 'retention_expired',
        nextAttemptAt: now,
      },
      update: { url: mediaFile.url },
    });
  }
}

async function runMediaRetentionCleanup() {
  try {
    const now = new Date();
    await queueExpiredMedia(now);
    const queued = await prisma.mediaDeleteQueue.findMany({
      where: { nextAttemptAt: { lte: now }, attempts: { lt: 5 } },
      orderBy: { nextAttemptAt: 'asc' },
      take: MAX_DELETE_BATCH,
    });

    for (const item of queued) {
      const mediaFile = await prisma.mediaFile.findUnique({
        where: { publicId: item.publicId },
        include: {
          receipts: {
            where: { downloadedAt: null },
            select: { id: true },
            take: 1,
          },
        },
      });
      if (!mediaFile) {
        await prisma.mediaDeleteQueue.delete({ where: { id: item.id } });
        continue;
      }

      // Legacy rows may predate namespace validation. Never let retention delete
      // avatars, notification art, or assets belonging to another Cloudinary cloud.
      if (!isManagedChatAsset(mediaFile.url, mediaFile.publicId)) {
        logger.error('Refusing to delete an unmanaged Cloudinary asset', {
          mediaFileId: mediaFile.id,
        });
        await prisma.mediaDeleteQueue.delete({ where: { id: item.id } });
        continue;
      }

      const deleteAfterExpired = mediaFile.deleteAfter
        && new Date(mediaFile.deleteAfter).getTime() <= now.getTime()
        && mediaFile.receipts.length === 0;
      const fallbackExpired = mediaFile.fallbackDeleteAt
        && new Date(mediaFile.fallbackDeleteAt).getTime() <= now.getTime();
      if (mediaFile.deletedAt || (!deleteAfterExpired && !fallbackExpired)) {
        await prisma.mediaDeleteQueue.delete({ where: { id: item.id } });
        continue;
      }

      const claimedAt = new Date();
      const claim = await prisma.mediaFile.updateMany({
        where: {
          id: mediaFile.id,
          deletedAt: null,
          OR: [
            {
              deleteAfter: { lte: now },
              receipts: { none: { downloadedAt: null } },
            },
            { fallbackDeleteAt: { lte: now } },
          ],
        },
        data: { deletedAt: claimedAt },
      });
      if (claim.count !== 1) {
        await prisma.mediaDeleteQueue.delete({ where: { id: item.id } });
        continue;
      }

      try {
        await cloudinaryService.deleteImage(item.publicId, mediaFile.resourceType);
        await prisma.$transaction([
          prisma.directMessage.updateMany({
            where: { mediaUrl: mediaFile.url },
            data: { mediaUrl: null },
          }),
          prisma.chatMessage.updateMany({
            where: { mediaUrl: mediaFile.url },
            data: { mediaUrl: null },
          }),
          prisma.mediaDeliveryReceipt.deleteMany({
            where: { mediaFileId: mediaFile.id },
          }),
          prisma.mediaDeleteQueue.delete({ where: { id: item.id } }),
        ]);
      } catch (error) {
        await prisma.mediaFile.updateMany({
          where: { id: mediaFile.id, deletedAt: claimedAt },
          data: { deletedAt: null },
        });
        const attempts = item.attempts + 1;
        const delay = Math.min(24 * 60 * 60 * 1000, 60_000 * (2 ** item.attempts));
        await prisma.mediaDeleteQueue.update({
          where: { id: item.id },
          data: {
            attempts,
            nextAttemptAt: new Date(now.getTime() + delay),
          },
        });
        logger.error('Cloudinary media cleanup attempt failed', {
          attempts,
          code: error?.code || 'CLOUDINARY_DELETE_FAILED',
        });
      }
    }

    const exhausted = await prisma.mediaDeleteQueue.count({ where: { attempts: { gte: 5 } } });
    if (exhausted > 0) {
      logger.error('Cloudinary media cleanup has exhausted retries', { count: exhausted });
    }
  } catch (error) {
    logger.error('Media retention cleanup failed', { code: error?.code || 'UNKNOWN' });
  }
}

let interval = null;

function startMediaRetentionCleanup() {
  if (interval) return;
  setTimeout(() => { void runMediaRetentionCleanup(); }, 20_000);
  interval = setInterval(() => { void runMediaRetentionCleanup(); }, CLEANUP_INTERVAL_MS);
  logger.info('Media retention cleanup started (every 6 hours)');
}

function stopMediaRetentionCleanup() {
  if (interval) {
    clearInterval(interval);
    interval = null;
  }
}

module.exports = {
  acknowledgeMediaReceived,
  registerMessageMedia,
  runMediaRetentionCleanup,
  startMediaRetentionCleanup,
  stopMediaRetentionCleanup,
};
