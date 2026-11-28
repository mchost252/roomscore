const cron = require('node-cron');
const { prisma } = require('../config/database');
const { getIO } = require('../socket/io');
const logger = require('../utils/logger');
const NotificationService = require('./notificationService');
const PushNotificationService = require('./pushNotificationService');

function formatMessage(message) {
  return {
    ...message,
    _id: message.id,
    message: message.content,
    sender: { ...message.fromUser, _id: message.fromUser.id },
    recipient: { ...message.toUser, _id: message.toUser.id },
    replyTo: message.replyToText
      ? { _id: message.replyToId, message: message.replyToText }
      : null,
  };
}

async function deliverScheduledMessage(messageId, senderId) {
  const message = await prisma.directMessage.findUnique({
    where: { id: messageId },
    include: {
      fromUser: { select: { id: true, username: true } },
      toUser: { select: { id: true, username: true } },
    },
  });
  if (!message || message.status !== 'scheduled') return null;
  if (senderId && message.fromUserId !== senderId) {
    throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
  }

  const [block, friendship] = await Promise.all([
    prisma.userBlock.findFirst({
      where: {
        OR: [
          { blockerId: message.fromUserId, blockedId: message.toUserId },
          { blockerId: message.toUserId, blockedId: message.fromUserId },
        ],
      },
      select: { id: true },
    }),
    prisma.friend.findFirst({
      where: {
        status: 'accepted',
        OR: [
          { fromUserId: message.fromUserId, toUserId: message.toUserId },
          { fromUserId: message.toUserId, toUserId: message.fromUserId },
        ],
      },
      select: { id: true },
    }),
  ]);
  if (block || !friendship) {
    const cancelled = await prisma.directMessage.updateMany({
      where: { id: message.id, status: 'scheduled' },
      data: { status: 'failed', scheduledFor: null },
    });
    if (cancelled.count > 0) {
      getIO()?.to(`user:${message.fromUserId}`).emit('dm:scheduled_failed', {
        messageId: message.id,
        code: block ? 'USER_BLOCKED' : 'FRIENDSHIP_ENDED',
        message: block
          ? 'The scheduled message was not sent because this conversation is blocked.'
          : 'The scheduled message was not sent because you are no longer friends.',
      });
    }
    return null;
  }

  const sentAt = senderId ? new Date() : (message.scheduledFor || new Date());
  const claimed = await prisma.directMessage.updateMany({
    where: { id: message.id, status: 'scheduled' },
    data: { status: 'sent', scheduledFor: null, createdAt: sentAt },
  });
  if (claimed.count === 0) return null;

  const delivered = { ...message, status: 'sent', scheduledFor: null, createdAt: sentAt };
  const formatted = formatMessage(delivered);
  const io = getIO();
  io?.to(`user:${message.toUserId}`).emit('new_direct_message', formatted);
  io?.to(`user:${message.fromUserId}`).emit('dm:scheduled_sent', {
    messageId: message.id,
    message: formatted,
    sentAt: sentAt.toISOString(),
  });

  const preference = await prisma.conversationPreference.findUnique({
    where: { userId_friendId: { userId: message.toUserId, friendId: message.fromUserId } },
    select: { muted: true },
  });
  let recipientOnline = false;
  if (typeof io?.isUserOnline === 'function') {
    try {
      recipientOnline = io.isUserOnline(message.toUserId);
    } catch (error) {
      logger.warn('Unable to verify scheduled-message recipient socket state; suppressing push');
      recipientOnline = true;
    }
  } else if (io?.in) {
    try {
      recipientOnline = (await io.in(`user:${message.toUserId}`).fetchSockets()).length > 0;
    } catch (error) {
      logger.warn('Unable to verify scheduled-message recipient socket state; suppressing push');
      recipientOnline = true;
    }
  }

  if (!preference?.muted) {
    const preview = message.content.length > 50
      ? `${message.content.slice(0, 50)}...`
      : message.content;
    await NotificationService.createNotification({
      recipientId: message.toUserId,
      type: 'direct_message',
      title: `Message from ${message.fromUser.username}`,
      message: preview,
      entityId: message.id,
      data: {
        messageId: message.id,
        friendId: message.fromUserId,
        senderId: message.fromUserId,
        senderUsername: message.fromUser.username,
      },
    });
    if (!recipientOnline) {
      PushNotificationService.notifyDirectMessage(
        message.toUserId,
        message.fromUser.username,
        preview,
        message.fromUserId,
        message.id,
      ).catch(() => logger.error('Scheduled-message push failed'));
    }
  }
  return formatted;
}

async function deliverDueMessages() {
  const due = await prisma.directMessage.findMany({
    where: { status: 'scheduled', scheduledFor: { lte: new Date() } },
    select: { id: true },
    orderBy: { scheduledFor: 'asc' },
    take: 100,
  });
  for (const message of due) {
    try {
      await deliverScheduledMessage(message.id);
    } catch (error) {
      logger.error(`Scheduled-message delivery failed: ${error?.message || 'unknown error'}`);
    }
  }
}

let started = false;
function startScheduledMessageService() {
  if (started) return;
  started = true;
  cron.schedule('*/5 * * * * *', () => {
    deliverDueMessages().catch(error => logger.error(`Scheduled-message sweep failed: ${error?.message || 'unknown error'}`));
  });
  logger.info('Scheduled-message service started (every 5 seconds)');
}

module.exports = {
  deliverDueMessages,
  deliverScheduledMessage,
  startScheduledMessageService,
};
