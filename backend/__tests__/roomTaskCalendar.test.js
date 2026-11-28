jest.mock('../config/database', () => ({
  prisma: {
    roomTask: { findMany: jest.fn() },
    taskCompletion: { findMany: jest.fn() },
    roomTaskAssignment: { findMany: jest.fn() },
  },
}));

jest.mock('../middleware/auth', () => ({
  protect: (req, _res, next) => {
    req.user = { id: 'user-1', timezone: 'UTC' };
    next();
  },
  isRoomMember: (_req, _res, next) => next(),
  isRoomAdmin: (_req, _res, next) => next(),
  getActiveRoomMemberIds: jest.fn(() => []),
}));

jest.mock('../middleware/validation', () => ({
  validate: () => (_req, _res, next) => next(),
  createTaskSchema: {},
  updateTaskSchema: {},
}));

jest.mock('../services/notificationService', () => ({}));
jest.mock('../services/pushNotificationService', () => ({}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));
jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue(undefined),
}));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const roomTasksRouter = require('../routes/tasks');

function createApp() {
  const app = express();
  app.use('/api/rooms', roomTasksRouter);
  app.use((error, _req, res, _next) => {
    res.status(500).json({ success: false, message: error.message });
  });
  return app;
}

describe('room task calendar range', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('returns only scheduled days, excludes dates before task creation, and preserves completion markers', async () => {
    prisma.roomTask.findMany.mockResolvedValue([
      {
        id: 'daily-task',
        title: 'Daily',
        taskType: 'daily',
        createdAt: new Date('2026-03-02T12:00:00.000Z'),
      },
      {
        id: 'monday-task',
        title: 'Monday',
        taskType: 'custom',
        daysOfWeek: '1',
        createdAt: new Date('2026-02-20T12:00:00.000Z'),
      },
      {
        id: 'one-time-task',
        title: 'One time',
        taskType: 'one-time',
        dueDate: new Date('2026-03-03T12:00:00.000Z'),
        createdAt: new Date('2026-02-20T12:00:00.000Z'),
      },
    ]);
    prisma.taskCompletion.findMany.mockResolvedValue([
      {
        taskId: 'daily-task',
        completionDate: '2026-03-02',
        completedAt: new Date('2026-03-02T18:00:00.000Z'),
        user: { id: 'user-1', username: 'test-user', avatar: null },
      },
    ]);
    prisma.roomTaskAssignment.findMany.mockResolvedValue([]);

    const response = await request(createApp())
      .get('/api/rooms/room-1/tasks/calendar')
      .query({ startDate: '2026-03-01', endDate: '2026-03-03' });

    expect(response.status).toBe(200);
    expect(response.body.tasksByDate['2026-03-01']).toHaveLength(0);
    expect(response.body.tasksByDate['2026-03-02'].map(task => task.id).sort())
      .toEqual(['daily-task', 'monday-task']);
    expect(response.body.tasksByDate['2026-03-02'].find(task => task.id === 'daily-task').completions)
      .toEqual([expect.objectContaining({ userId: 'user-1' })]);
    expect(response.body.tasksByDate['2026-03-03'].map(task => task.id).sort())
      .toEqual(['daily-task', 'one-time-task']);
  });

  test('rejects calendar ranges longer than 62 days before querying tasks', async () => {
    const response = await request(createApp())
      .get('/api/rooms/room-1/tasks/calendar')
      .query({ startDate: '2026-01-01', endDate: '2026-04-01' });

    expect(response.status).toBe(400);
    expect(prisma.roomTask.findMany).not.toHaveBeenCalled();
  });

  test('returns compact current-user activity without loading assignments', async () => {
    prisma.roomTask.findMany.mockResolvedValue([
      {
        id: 'daily-task',
        taskType: 'daily',
        createdAt: new Date('2026-03-01T12:00:00.000Z'),
      },
    ]);
    prisma.taskCompletion.findMany.mockResolvedValue([
      { taskId: 'daily-task', completionDate: '2026-03-02' },
    ]);

    const response = await request(createApp())
      .get('/api/rooms/room-1/tasks/calendar')
      .query({ startDate: '2026-03-01', endDate: '2026-03-02', summary: 'true' });

    expect(response.status).toBe(200);
    expect(response.body.activityByDate).toEqual({
      '2026-03-01': { taskCount: 1, completedTaskCount: 0 },
      '2026-03-02': { taskCount: 1, completedTaskCount: 1 },
    });
    expect(response.body.tasksByDate).toBeUndefined();
    expect(prisma.taskCompletion.findMany).toHaveBeenCalledWith({
      where: {
        roomId: 'room-1',
        completionDate: {
          gte: '2026-03-01',
          lte: '2026-03-02',
        },
        userId: 'user-1',
      },
    });
    expect(prisma.roomTaskAssignment.findMany).not.toHaveBeenCalled();
  });
});
