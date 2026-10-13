jest.mock('passport', () => ({
  authenticate: jest.fn(() => (_req, _res, next) => next()),
}));

jest.mock('../config/database', () => ({ prisma: {} }));
jest.mock('../middleware/auth', () => ({
  protect: (_req, _res, next) => next(),
}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));
jest.mock('../services/cloudinaryService', () => ({}));
jest.mock('../utils/streak', () => ({ recordDailyActivity: jest.fn() }));
jest.mock('../services/locationService', () => ({ updateUserLocation: jest.fn() }));

const express = require('express');
const request = require('supertest');
const authRoutes = require('../routes/auth');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/auth', authRoutes);
  return app;
}

describe('authentication rate limits', () => {
  const app = createApp();

  test.each([
    ['/auth/login', 10],
    ['/auth/register', 5],
  ])('limits repeated requests to %s', async (path, allowedRequests) => {
    for (let attempt = 0; attempt < allowedRequests; attempt += 1) {
      const response = await request(app).post(path).send({});
      expect(response.status).not.toBe(429);
    }

    const limitedResponse = await request(app).post(path).send({});
    expect(limitedResponse.status).toBe(429);
  });
});
