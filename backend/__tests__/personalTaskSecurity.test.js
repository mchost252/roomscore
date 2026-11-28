jest.mock('../config/database', () => ({
  prisma: {
    personalTask: {
      findFirst: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));
jest.mock('../middleware/auth', () => ({
  protect: (req, _res, next) => {
    req.user = { id: 'task-test-user', timezone: 'America/Los_Angeles', streak: 0 };
    next();
  },
}));
jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../utils/streak', () => ({
  getLocalDayKey: jest.fn(() => '2026-10-19'),
  recordDailyActivity: jest.fn().mockResolvedValue({
    changed: false,
    streak: 0,
    longestStreak: 0,
  }),
}));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const { recordDailyActivity } = require('../utils/streak');
const personalTasksRouter = require('../routes/personalTasks');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/personal-tasks', personalTasksRouter);
  app.use((error, _req, res, _next) => {
    res.status(500).json({ success: false, message: error.message });
  });
  return app;
}

describe('personal task ownership and completion concurrency', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('does not reveal or mutate another user task on update or delete', async () => {
    prisma.personalTask.findFirst.mockResolvedValue(null);
    const app = createApp();

    const updateResponse = await request(app)
      .put('/api/personal-tasks/another-users-task')
      .send({ title: 'Tampered title' });
    const deleteResponse = await request(app)
      .delete('/api/personal-tasks/another-users-task');

    expect(updateResponse.status).toBe(404);
    expect(deleteResponse.status).toBe(404);
    expect(prisma.personalTask.findFirst).toHaveBeenCalledWith({
      where: { id: 'another-users-task', userId: 'task-test-user' },
    });
  });

  test('awards completion XP only once when duplicate completion requests race', async () => {
    const incompleteTask = {
      id: 'daily-task',
      userId: 'task-test-user',
      taskType: 'daily',
      isCompleted: false,
      completedAt: null,
      points: 10,
      priority: 'medium',
    };
    const completedTask = { ...incompleteTask, isCompleted: true, completedAt: new Date() };
    prisma.personalTask.findFirst
      .mockResolvedValueOnce(incompleteTask)
      .mockResolvedValueOnce(incompleteTask)
      .mockResolvedValueOnce(completedTask);

    let completionClaimed = false;
    const transaction = {
      personalTask: {
        updateMany: jest.fn(async ({ where }) => {
          expect(where.userId).toBe('task-test-user');
          if (completionClaimed) return { count: 0 };
          completionClaimed = true;
          return { count: 1 };
        }),
        findFirst: jest.fn().mockResolvedValue(completedTask),
      },
      user: { update: jest.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementation(async callback => callback(transaction));

    const app = createApp();
    const [first, second] = await Promise.all([
      request(app).post('/api/personal-tasks/daily-task/complete'),
      request(app).post('/api/personal-tasks/daily-task/complete'),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 400]);
    expect(transaction.personalTask.updateMany).toHaveBeenCalledTimes(2);
    expect(transaction.user.update).toHaveBeenCalledTimes(1);
    expect(recordDailyActivity).toHaveBeenCalledTimes(1);
  });
});
