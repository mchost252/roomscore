jest.mock('../config/database', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    personalTask: { findMany: jest.fn() },
  },
}));
jest.mock('../middleware/auth', () => ({
  protect: (req, _res, next) => {
    req.user = {
      id: 'ai-chat-test-user',
      username: 'Tester',
      timezone: 'Africa/Lagos',
      locale: 'en-NG',
    };
    next();
  },
}));
jest.mock('../services/aiService', () => ({
  generateTaskNote: jest.fn(),
  detectVagueness: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const aiRouter = require('../routes/ai');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/ai', aiRouter);
  return app;
}

describe('authenticated AI chat failure handling', () => {
  const originalFetch = global.fetch;
  const originalApiKey = process.env.GEMINI_API_KEY;
  const originalModel = process.env.GEMINI_MODEL;

  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'test-provider-key';
    delete process.env.GEMINI_MODEL;
    prisma.user.findUnique.mockResolvedValue({
      username: 'Tester',
      aiProfile: null,
    });
    prisma.personalTask.findMany.mockResolvedValue([]);
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ reply: 'Hello.', taskSuggestion: null }) }] } }],
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalApiKey;
    if (originalModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = originalModel;
    jest.clearAllMocks();
  });

  test('returns an unavailable response when personal context cannot be loaded', async () => {
    prisma.personalTask.findMany.mockRejectedValue(new Error('database unavailable'));

    const response = await request(createApp())
      .post('/api/ai/chat')
      .send({ message: 'What should I do today?' });

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      success: false,
      error: 'AI_CONTEXT_UNAVAILABLE',
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('does not report provider failures as successful assistant replies', async () => {
    global.fetch.mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => 'provider details must not be returned',
    });

    const response = await request(createApp())
      .post('/api/ai/chat')
      .send({ message: 'What should I do today?' });

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      success: false,
      error: 'AI_PROVIDER_UNAVAILABLE',
    });
    expect(response.body.message).not.toContain('provider details');
  });

  test('returns a successful assistant reply when context and provider are available', async () => {
    const response = await request(createApp())
      .post('/api/ai/chat')
      .send({ message: 'Hello' });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      success: true,
      reply: 'Hello.',
      taskSuggestion: null,
    });
    const requestBody = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(requestBody.systemInstruction.parts[0].text).toContain('(Africa/Lagos)');
  });
});
