jest.mock('../config/database', () => ({
  prisma: {
    deletedAccountEmail: {
      findUnique: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
      delete: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    "$transaction": jest.fn(),
  },
}));

jest.mock('../services/notificationService', () => ({}));
jest.mock('../services/pushNotificationService', () => ({}));
jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue([]),
}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const { prisma } = require('../config/database');
const { isEmailBlocked, hashEmail } = require('../utils/deletedAccountEmail');
const authRouter = require('../routes/auth');

describe('deleted account email blocklist', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.DELETED_EMAIL_HMAC_SECRET = process.env.DELETED_EMAIL_HMAC_SECRET || 'test-secret';
  });

  test('hashEmail produces deterministic HMAC for normalized email', () => {
    const h1 = hashEmail('User@Example.COM');
    const h2 = hashEmail('user@example.com');
    expect(h1).toBe(h2);
    expect(typeof h1).toBe('string');
    expect(h1.length).toBeGreaterThan(10);
  });

  test('isEmailBlocked returns true if blocked record exists', async () => {
    prisma.deletedAccountEmail.findUnique.mockResolvedValue({ emailHash: 'abc123' });
    const blocked = await isEmailBlocked('test@example.com');
    expect(blocked).toBe(true);
    expect(prisma.deletedAccountEmail.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { emailHash: expect.any(String) } })
    );
  });

  test('isEmailBlocked returns false if no blocked record', async () => {
    prisma.deletedAccountEmail.findUnique.mockResolvedValue(null);
    const blocked = await isEmailBlocked('test@example.com');
    expect(blocked).toBe(false);
  });

  test('DELETE /account blocks email and deletes user in transaction', async () => {
    const layer = authRouter.stack.find(entry =>
      entry.route?.path === '/account' && entry.route.methods.delete
    );
    expect(layer).toBeDefined();
    const handlers = layer.route.stack;
    const handler = handlers[handlers.length - 1].handle;

    const req = {
      user: { id: 'user-1' },
      body: { confirm: 'DELETE', password: 'pass123' },
    };
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    const next = jest.fn();

    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', email: 'User@Example.COM', password: '$2a$10$test' });
    const bcrypt = require('bcryptjs');
    jest.spyOn(bcrypt, 'compare').mockResolvedValue(true);
    prisma.$transaction.mockImplementation(async (fn) => {
      const tx = {
        deletedAccountEmail: { create: jest.fn().mockResolvedValue({}) },
        user: { delete: jest.fn().mockResolvedValue({}) },
      };
      return fn(tx);
    });

    await handler(req, res, next);

    expect(prisma.$transaction).toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ success: true, message: 'Account deleted' });
  });
});