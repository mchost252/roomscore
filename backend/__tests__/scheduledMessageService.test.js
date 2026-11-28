jest.mock('../config/database', () => ({
  prisma: {
    directMessage: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    conversationPreference: { findUnique: jest.fn() },
    userBlock: { findFirst: jest.fn() },
    friend: { findFirst: jest.fn() },
  },
}));
jest.mock('../socket/io', () => ({ getIO: jest.fn() }));
jest.mock('../services/notificationService', () => ({ createNotification: jest.fn() }));
jest.mock('../services/pushNotificationService', () => ({ notifyDirectMessage: jest.fn().mockResolvedValue({ success: true }) }));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const { prisma } = require('../config/database');
const { getIO } = require('../socket/io');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');
const { deliverScheduledMessage } = require('../services/scheduledMessageService');

describe('scheduled direct messages', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getIO.mockReturnValue({
      to: jest.fn(() => ({ emit: jest.fn() })),
      isUserOnline: jest.fn(() => false),
    });
    prisma.conversationPreference.findUnique.mockResolvedValue({ muted: false });
    prisma.userBlock.findFirst.mockResolvedValue(null);
    prisma.friend.findFirst.mockResolvedValue({ id: 'friendship-1' });
  });

  test('claims and delivers a due message exactly once', async () => {
    const scheduledFor = new Date();
    prisma.directMessage.findUnique.mockResolvedValue({
      id: 'scheduled-1',
      fromUserId: 'sender-1',
      toUserId: 'recipient-1',
      content: 'See you at six',
      status: 'scheduled',
      scheduledFor,
      replyToText: null,
      fromUser: { id: 'sender-1', username: 'Emma' },
      toUser: { id: 'recipient-1', username: 'Ari' },
    });
    prisma.directMessage.updateMany.mockResolvedValue({ count: 1 });

    const result = await deliverScheduledMessage('scheduled-1', 'sender-1');

    expect(result.status).toBe('sent');
    expect(prisma.directMessage.updateMany).toHaveBeenCalledWith({
      where: { id: 'scheduled-1', status: 'scheduled' },
      data: { status: 'sent', scheduledFor: null, createdAt: expect.any(Date) },
    });
    expect(result.createdAt).toEqual(expect.any(Date));
    expect(NotificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ recipientId: 'recipient-1', entityId: 'scheduled-1' }),
    );
  });

  test('uses the intended scheduled timestamp for automatic delivery', async () => {
    const scheduledFor = new Date('2026-11-20T18:30:00.000Z');
    prisma.directMessage.findUnique.mockResolvedValue({
      id: 'scheduled-auto',
      fromUserId: 'sender-1',
      toUserId: 'recipient-1',
      content: 'Automatic delivery',
      status: 'scheduled',
      scheduledFor,
      replyToText: null,
      fromUser: { id: 'sender-1', username: 'Emma' },
      toUser: { id: 'recipient-1', username: 'Ari' },
    });
    prisma.directMessage.updateMany.mockResolvedValue({ count: 1 });

    const result = await deliverScheduledMessage('scheduled-auto');

    expect(result.createdAt).toEqual(scheduledFor);
    expect(prisma.directMessage.updateMany).toHaveBeenCalledWith({
      where: { id: 'scheduled-auto', status: 'scheduled' },
      data: { status: 'sent', scheduledFor: null, createdAt: scheduledFor },
    });
  });

  test('persists an in-app notification but does not push when the recipient is online', async () => {
    getIO.mockReturnValue({
      to: jest.fn(() => ({ emit: jest.fn() })),
      isUserOnline: jest.fn(() => true),
    });
    prisma.directMessage.findUnique.mockResolvedValue({
      id: 'scheduled-online',
      fromUserId: 'sender-1',
      toUserId: 'recipient-1',
      content: 'See you soon',
      status: 'scheduled',
      scheduledFor: new Date(),
      replyToText: null,
      fromUser: { id: 'sender-1', username: 'Emma' },
      toUser: { id: 'recipient-1', username: 'Ari' },
    });
    prisma.directMessage.updateMany.mockResolvedValue({ count: 1 });

    await deliverScheduledMessage('scheduled-online', 'sender-1');

    expect(NotificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ recipientId: 'recipient-1', entityId: 'scheduled-online' }),
    );
    expect(PushNotificationService.notifyDirectMessage).not.toHaveBeenCalled();
  });

  test('cancels a scheduled message when either participant blocked the other', async () => {
    const room = { emit: jest.fn() };
    const io = { to: jest.fn(() => room) };
    getIO.mockReturnValue(io);
    prisma.userBlock.findFirst.mockResolvedValue({ id: 'block-1' });
    prisma.directMessage.findUnique.mockResolvedValue({
      id: 'scheduled-blocked',
      fromUserId: 'sender-1',
      toUserId: 'recipient-1',
      content: 'Do not deliver',
      status: 'scheduled',
      fromUser: { id: 'sender-1', username: 'Emma' },
      toUser: { id: 'recipient-1', username: 'Ari' },
    });
    prisma.directMessage.updateMany.mockResolvedValue({ count: 1 });

    await expect(deliverScheduledMessage('scheduled-blocked')).resolves.toBeNull();

    expect(prisma.directMessage.updateMany).toHaveBeenCalledWith({
      where: { id: 'scheduled-blocked', status: 'scheduled' },
      data: { status: 'failed', scheduledFor: null },
    });
    expect(room.emit).toHaveBeenCalledWith('dm:scheduled_failed', {
      messageId: 'scheduled-blocked',
      code: 'USER_BLOCKED',
      message: 'The scheduled message was not sent because this conversation is blocked.',
    });
    expect(NotificationService.createNotification).not.toHaveBeenCalled();
    expect(PushNotificationService.notifyDirectMessage).not.toHaveBeenCalled();
  });

  test('does not deliver when another worker already claimed it', async () => {
    prisma.directMessage.findUnique.mockResolvedValue({
      id: 'scheduled-1',
      fromUserId: 'sender-1',
      toUserId: 'recipient-1',
      content: 'Hello',
      status: 'scheduled',
      fromUser: { id: 'sender-1', username: 'Emma' },
      toUser: { id: 'recipient-1', username: 'Ari' },
    });
    prisma.directMessage.updateMany.mockResolvedValue({ count: 0 });

    await expect(deliverScheduledMessage('scheduled-1')).resolves.toBeNull();
    expect(NotificationService.createNotification).not.toHaveBeenCalled();
  });

  test('cancels delivery when the friendship is no longer accepted', async () => {
    const room = { emit: jest.fn() };
    getIO.mockReturnValue({ to: jest.fn(() => room) });
    prisma.friend.findFirst.mockResolvedValue(null);
    prisma.directMessage.findUnique.mockResolvedValue({
      id: 'scheduled-unfriended',
      fromUserId: 'sender-1',
      toUserId: 'recipient-1',
      content: 'Do not deliver',
      status: 'scheduled',
      fromUser: { id: 'sender-1', username: 'Emma' },
      toUser: { id: 'recipient-1', username: 'Ari' },
    });
    prisma.directMessage.updateMany.mockResolvedValue({ count: 1 });

    await expect(deliverScheduledMessage('scheduled-unfriended')).resolves.toBeNull();

    expect(prisma.directMessage.updateMany).toHaveBeenCalledWith({
      where: { id: 'scheduled-unfriended', status: 'scheduled' },
      data: { status: 'failed', scheduledFor: null },
    });
    expect(room.emit).toHaveBeenCalledWith('dm:scheduled_failed', {
      messageId: 'scheduled-unfriended',
      code: 'FRIENDSHIP_ENDED',
      message: 'The scheduled message was not sent because you are no longer friends.',
    });
    expect(NotificationService.createNotification).not.toHaveBeenCalled();
  });
});
