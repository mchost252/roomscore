process.env.CLOUDINARY_CLOUD_NAME = 'demo';

jest.mock('../config/database', () => ({
  prisma: {
    mediaDeliveryReceipt: {
      findFirst: jest.fn(),
      updateMany: jest.fn(),
      createMany: jest.fn(),
      upsert: jest.fn(),
      deleteMany: jest.fn(),
    },
    mediaFile: {
      updateMany: jest.fn(),
      upsert: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      delete: jest.fn(),
    },
    mediaDeleteQueue: {
      deleteMany: jest.fn(),
      upsert: jest.fn(),
      findMany: jest.fn(),
      delete: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    directMessage: { updateMany: jest.fn() },
    chatMessage: { updateMany: jest.fn() },
    $transaction: jest.fn().mockResolvedValue([]),
  },
}));

jest.mock('../services/cloudinaryService', () => ({
  ...jest.requireActual('../services/cloudinaryService'),
  deleteImage: jest.fn(),
}));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const cloudinaryService = require('../services/cloudinaryService');
const { prisma } = require('../config/database');
const {
  acknowledgeMediaReceived,
  registerMessageMedia,
  runMediaRetentionCleanup,
} = require('../services/mediaRetentionService');

describe('attachment download retention', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$transaction.mockResolvedValue([]);
  });

  test('starts the one-week retention window only after every recipient downloads', async () => {
    prisma.mediaDeliveryReceipt.findFirst
      .mockResolvedValueOnce({ id: 'receipt-1', mediaFileId: 'media-1' })
      .mockResolvedValueOnce({ id: 'receipt-2', mediaFileId: 'media-1' });
    const beforeFirstReceipt = Date.now();
    await expect(acknowledgeMediaReceived('recipient-1', 'message-1')).resolves.toBe(true);
    expect(prisma.mediaFile.updateMany.mock.calls[0][0].data.deleteAfter.getTime()).toBeGreaterThanOrEqual(
      beforeFirstReceipt + 7 * 24 * 60 * 60 * 1000,
    );

    const beforeLastReceipt = Date.now();
    await expect(acknowledgeMediaReceived('recipient-2', 'message-1')).resolves.toBe(true);

    const update = prisma.mediaFile.updateMany.mock.calls[1][0];
    expect(update.where).toEqual({ id: 'media-1', deletedAt: null });
    expect(update.data.deleteAfter.getTime()).toBeGreaterThanOrEqual(
      beforeLastReceipt + 7 * 24 * 60 * 60 * 1000,
    );
  });

  test('tracks each intended recipient for a new Cloudinary attachment', async () => {
    prisma.mediaFile.upsert.mockResolvedValue({
      id: 'media-1',
      publicId: 'krios/chat/photo-1',
    });

    await registerMessageMedia(prisma, {
      messageId: 'message-1',
      messageType: 'room',
      mediaUrl: 'https://res.cloudinary.com/demo/image/upload/v1/krios/chat/photo-1.jpg',
      mediaType: 'image',
      mediaSize: 1024,
      uploadedById: 'sender-1',
      recipientIds: ['sender-1', 'member-1', 'member-2', 'member-1'],
    });

    expect(prisma.mediaFile.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        resourceType: 'image',
        refCount: 1,
        deleteAfter: null,
        fallbackDeleteAt: expect.any(Date),
      }),
    }));
    expect(prisma.mediaDeliveryReceipt.createMany).toHaveBeenCalledWith({
      data: [
        { mediaFileId: 'media-1', messageId: 'message-1', messageType: 'room', userId: 'member-1' },
        { mediaFileId: 'media-1', messageId: 'message-1', messageType: 'room', userId: 'member-2' },
      ],
      skipDuplicates: true,
    });
    expect(prisma.mediaDeleteQueue.deleteMany).toHaveBeenCalledWith({
      where: { publicId: 'krios/chat/photo-1' },
    });
  });

  test('does not re-register an asset already claimed or completed for deletion', async () => {
    prisma.mediaFile.findUnique.mockResolvedValue({ deletedAt: new Date() });

    await expect(registerMessageMedia(prisma, {
      messageId: 'message-2',
      messageType: 'direct',
      mediaUrl: 'https://res.cloudinary.com/demo/image/upload/v1/krios/chat/photo-1.jpg',
      mediaType: 'image',
      uploadedById: 'sender-1',
      recipientIds: ['recipient-1'],
    })).rejects.toThrow('This Cloudinary asset has already been deleted');

    expect(prisma.mediaFile.upsert).not.toHaveBeenCalled();
    expect(prisma.mediaDeliveryReceipt.createMany).not.toHaveBeenCalled();
  });

  test('rejects registration if deletion is claimed after the initial asset lookup', async () => {
    prisma.mediaFile.findUnique.mockResolvedValue({ deletedAt: null });
    prisma.mediaFile.upsert.mockResolvedValue({
      id: 'media-1',
      publicId: 'krios/chat/photo-1',
      deletedAt: new Date(),
    });

    await expect(registerMessageMedia(prisma, {
      messageId: 'message-3',
      messageType: 'direct',
      mediaUrl: 'https://res.cloudinary.com/demo/image/upload/v1/krios/chat/photo-1.jpg',
      mediaType: 'image',
      uploadedById: 'sender-1',
      recipientIds: ['recipient-1'],
    })).rejects.toThrow('This Cloudinary asset is being deleted');

    expect(prisma.mediaDeliveryReceipt.createMany).not.toHaveBeenCalled();
  });

  test('deletes expired assets through the retryable server-side queue', async () => {
    const mediaFile = {
      id: 'media-1',
      publicId: 'krios/chat/photo-1',
      url: 'https://res.cloudinary.com/demo/image/upload/v1/krios/chat/photo-1.jpg',
      resourceType: 'image',
      deleteAfter: new Date(Date.now() - 1000),
      deletedAt: null,
      receipts: [],
    };
    prisma.mediaFile.findMany.mockResolvedValue([mediaFile]);
    prisma.mediaFile.findUnique.mockResolvedValue(mediaFile);
    prisma.mediaDeleteQueue.findMany.mockResolvedValue([{
      id: 'delete-1',
      publicId: mediaFile.publicId,
      attempts: 0,
    }]);
    prisma.mediaDeleteQueue.count.mockResolvedValue(0);
    prisma.mediaFile.updateMany.mockResolvedValue({ count: 1 });
    cloudinaryService.deleteImage.mockResolvedValue(true);

    await runMediaRetentionCleanup();

    expect(prisma.mediaFile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: expect.arrayContaining([
          expect.objectContaining({
            deleteAfter: expect.any(Object),
            receipts: { none: { downloadedAt: null } },
          }),
          { fallbackDeleteAt: expect.any(Object) },
        ]),
      }),
    }));
    expect(prisma.mediaFile.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'media-1',
        deletedAt: null,
        OR: expect.any(Array),
      }),
      data: { deletedAt: expect.any(Date) },
    }));
    expect(cloudinaryService.deleteImage).toHaveBeenCalledWith('krios/chat/photo-1', 'image');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  test('does not delete an asset if a receipt or reuse invalidates the atomic deletion claim', async () => {
    const mediaFile = {
      id: 'media-1',
      publicId: 'krios/chat/photo-1',
      url: 'https://res.cloudinary.com/demo/image/upload/v1/krios/chat/photo-1.jpg',
      resourceType: 'image',
      deleteAfter: new Date(Date.now() - 1000),
      deletedAt: null,
      receipts: [],
    };
    prisma.mediaFile.findMany.mockResolvedValue([mediaFile]);
    prisma.mediaFile.findUnique.mockResolvedValue(mediaFile);
    prisma.mediaFile.updateMany.mockResolvedValue({ count: 0 });
    prisma.mediaDeleteQueue.findMany.mockResolvedValue([{
      id: 'delete-raced',
      publicId: mediaFile.publicId,
      attempts: 0,
    }]);
    prisma.mediaDeleteQueue.count.mockResolvedValue(0);

    await runMediaRetentionCleanup();

    expect(cloudinaryService.deleteImage).not.toHaveBeenCalled();
    expect(prisma.mediaDeleteQueue.delete).toHaveBeenCalledWith({ where: { id: 'delete-raced' } });
  });

  test('keeps deletion queued and backs off after Cloudinary errors', async () => {
    const mediaFile = {
      id: 'media-1',
      publicId: 'krios/chat/photo-1',
      url: 'https://res.cloudinary.com/demo/image/upload/v1/krios/chat/photo-1.jpg',
      resourceType: 'image',
      deleteAfter: new Date(Date.now() - 1000),
      deletedAt: null,
      receipts: [],
    };
    prisma.mediaFile.findMany.mockResolvedValue([mediaFile]);
    prisma.mediaFile.findUnique.mockResolvedValue(mediaFile);
    prisma.mediaDeleteQueue.findMany.mockResolvedValue([{
      id: 'delete-1',
      publicId: mediaFile.publicId,
      attempts: 2,
    }]);
    prisma.mediaDeleteQueue.count.mockResolvedValue(0);
    prisma.mediaFile.updateMany.mockResolvedValue({ count: 1 });
    cloudinaryService.deleteImage.mockRejectedValue(new Error('provider unavailable'));

    await runMediaRetentionCleanup();

    expect(prisma.mediaDeleteQueue.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'delete-1' },
      data: expect.objectContaining({
        attempts: 3,
        nextAttemptAt: expect.any(Date),
      }),
    }));
    expect(prisma.mediaFile.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: { id: 'media-1', deletedAt: expect.any(Date) },
      data: { deletedAt: null },
    }));
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test('drops a stale delete job when a reused asset is no longer expired', async () => {
    const mediaFile = {
      id: 'media-1',
      publicId: 'krios/chat/photo-1',
      url: 'https://res.cloudinary.com/demo/image/upload/v1/krios/chat/photo-1.jpg',
      resourceType: 'image',
      deleteAfter: null,
      fallbackDeleteAt: new Date(Date.now() + 60_000),
      deletedAt: null,
      receipts: [{ id: 'pending-recipient' }],
    };
    prisma.mediaFile.findMany.mockResolvedValue([]);
    prisma.mediaFile.findUnique.mockResolvedValue(mediaFile);
    prisma.mediaDeleteQueue.findMany.mockResolvedValue([{
      id: 'stale-delete',
      publicId: mediaFile.publicId,
      attempts: 0,
    }]);
    prisma.mediaDeleteQueue.count.mockResolvedValue(0);

    await runMediaRetentionCleanup();

    expect(cloudinaryService.deleteImage).not.toHaveBeenCalled();
    expect(prisma.mediaDeleteQueue.delete).toHaveBeenCalledWith({ where: { id: 'stale-delete' } });
  });

  test('deletes at the 30-day fallback even when a recipient never downloaded', async () => {
    const mediaFile = {
      id: 'media-fallback',
      publicId: 'krios/chat/photo-fallback',
      url: 'https://res.cloudinary.com/demo/image/upload/v1/krios/chat/photo-fallback.jpg',
      resourceType: 'image',
      deleteAfter: null,
      fallbackDeleteAt: new Date(Date.now() - 1000),
      deletedAt: null,
      receipts: [{ id: 'pending-recipient' }],
    };
    prisma.mediaFile.findMany.mockResolvedValue([mediaFile]);
    prisma.mediaFile.findUnique.mockResolvedValue(mediaFile);
    prisma.mediaFile.updateMany.mockResolvedValue({ count: 1 });
    prisma.mediaDeleteQueue.findMany.mockResolvedValue([{
      id: 'fallback-delete',
      publicId: mediaFile.publicId,
      attempts: 0,
    }]);
    prisma.mediaDeleteQueue.count.mockResolvedValue(0);
    cloudinaryService.deleteImage.mockResolvedValue(true);

    await runMediaRetentionCleanup();

    expect(prisma.mediaFile.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'media-fallback',
        OR: expect.arrayContaining([
          { fallbackDeleteAt: { lte: expect.any(Date) } },
        ]),
      }),
    }));
    expect(cloudinaryService.deleteImage).toHaveBeenCalledWith(
      'krios/chat/photo-fallback',
      'image',
    );
  });

  test('falls back to receipt upserts when SQLite rejects skipDuplicates', async () => {
    prisma.mediaFile.upsert.mockResolvedValue({
      id: 'media-sqlite',
      publicId: 'krios/chat/photo-sqlite',
    });
    prisma.mediaDeliveryReceipt.createMany.mockRejectedValue(new Error('Unknown argument skipDuplicates'));

    await registerMessageMedia(prisma, {
      messageId: 'message-sqlite',
      messageType: 'direct',
      mediaUrl: 'https://res.cloudinary.com/demo/image/upload/v1/krios/chat/photo-sqlite.jpg',
      mediaType: 'image',
      uploadedById: 'sender-1',
      recipientIds: ['recipient-1'],
    });

    expect(prisma.mediaDeliveryReceipt.upsert).toHaveBeenCalledWith({
      where: {
        mediaFileId_messageId_userId: {
          mediaFileId: 'media-sqlite',
          messageId: 'message-sqlite',
          userId: 'recipient-1',
        },
      },
      create: {
        mediaFileId: 'media-sqlite',
        messageId: 'message-sqlite',
        messageType: 'direct',
        userId: 'recipient-1',
      },
      update: {},
    });
  });

  test.each([
    'https://res.cloudinary.com/demo/image/upload/v1/krios/avatars/user-1.jpg',
    'https://res.cloudinary.com/demo/image/upload/v1/krios/notifications/notice-1.jpg',
    'https://res.cloudinary.com/other-cloud/image/upload/v1/krios/chat/dm/photo-1.jpg',
  ])('rejects unmanaged Cloudinary message media: %s', async mediaUrl => {
    await expect(registerMessageMedia(prisma, {
      messageId: 'message-unmanaged',
      messageType: 'direct',
      mediaUrl,
      mediaType: 'image',
      uploadedById: 'sender-1',
      recipientIds: ['recipient-1'],
    })).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_CHAT_MEDIA',
    });

    expect(prisma.mediaFile.upsert).not.toHaveBeenCalled();
    expect(prisma.mediaDeleteQueue.deleteMany).not.toHaveBeenCalled();
  });

  test('drops legacy delete jobs for assets outside the managed chat namespace', async () => {
    const mediaFile = {
      id: 'avatar-media',
      publicId: 'krios/avatars/user-1',
      url: 'https://res.cloudinary.com/demo/image/upload/v1/krios/avatars/user-1.jpg',
      resourceType: 'image',
      deleteAfter: new Date(Date.now() - 1000),
      deletedAt: null,
      receipts: [],
    };
    prisma.mediaFile.findMany.mockResolvedValue([]);
    prisma.mediaFile.findUnique.mockResolvedValue(mediaFile);
    prisma.mediaDeleteQueue.findMany.mockResolvedValue([{
      id: 'unsafe-delete',
      publicId: mediaFile.publicId,
      attempts: 0,
    }]);
    prisma.mediaDeleteQueue.count.mockResolvedValue(0);

    await runMediaRetentionCleanup();

    expect(cloudinaryService.deleteImage).not.toHaveBeenCalled();
    expect(prisma.mediaFile.updateMany).not.toHaveBeenCalled();
    expect(prisma.mediaDeleteQueue.delete).toHaveBeenCalledWith({ where: { id: 'unsafe-delete' } });
  });
});
