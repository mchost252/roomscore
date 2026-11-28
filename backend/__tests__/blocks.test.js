jest.mock('../config/database', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock('../middleware/auth', () => ({
  protect: (req, _res, next) => {
    req.user = { id: 'blocker-1' };
    next();
  },
}));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const blocksRouter = require('../routes/blocks');

describe('block user', () => {
  const transaction = {
    friend: { deleteMany: jest.fn() },
    friendship: { deleteMany: jest.fn() },
    userBlock: { upsert: jest.fn() },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue({
      id: 'blocked-1',
      username: 'blocked',
      avatar: null,
    });
    transaction.friend.deleteMany.mockResolvedValue({ count: 1 });
    transaction.friendship.deleteMany.mockResolvedValue({ count: 1 });
    transaction.userBlock.upsert.mockResolvedValue({
      id: 'block-1',
      blockerId: 'blocker-1',
      blockedId: 'blocked-1',
      createdAt: new Date('2025-01-01T00:00:00.000Z'),
    });
    prisma.$transaction.mockImplementation(callback => callback(transaction));
  });

  test('removes requests and friendship without notifying the blocked user', async () => {
    const emitter = { emit: jest.fn() };
    const io = {
      to: jest.fn(() => emitter),
      pruneDmSubscriptionsBetween: jest.fn(),
    };
    const app = express();
    app.use(express.json());
    app.set('io', io);
    app.use('/api/blocks', blocksRouter);

    const response = await request(app)
      .post('/api/blocks')
      .send({ userId: 'blocked-1' });

    expect(response.status).toBe(200);
    expect(transaction.friend.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { fromUserId: 'blocker-1', toUserId: 'blocked-1' },
          { fromUserId: 'blocked-1', toUserId: 'blocker-1' },
        ],
      },
    });
    expect(transaction.friendship.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { userAId: 'blocker-1', userBId: 'blocked-1' },
          { userAId: 'blocked-1', userBId: 'blocker-1' },
        ],
      },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(io.to).toHaveBeenCalledTimes(1);
    expect(io.to).toHaveBeenCalledWith('user:blocker-1');
    expect(emitter.emit).toHaveBeenCalledWith('user:blocked', {
      userId: 'blocker-1',
      blockedUserId: 'blocked-1',
    });
    expect(io.pruneDmSubscriptionsBetween).toHaveBeenCalledWith('blocker-1', 'blocked-1');
  });
});
