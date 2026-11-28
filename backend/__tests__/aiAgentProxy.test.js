jest.mock('../config/database', () => ({ prisma: {} }));
jest.mock('../middleware/auth', () => ({
  protect: (req, _res, next) => {
    req.user = { id: 'signed-in-user', username: 'SignedIn' };
    next();
  },
}));
jest.mock('../services/aiService', () => ({
  generateTaskNote: jest.fn(),
  detectVagueness: jest.fn(),
}));

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const aiRouter = require('../routes/ai');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/ai', aiRouter);
  return app;
}

describe('authenticated AI agent proxy', () => {
  const originalFetch = global.fetch;
  const originalAgentUrl = process.env.AI_AGENT_URL;
  const originalAgentSecret = process.env.AI_AGENT_JWT_SECRET;

  beforeEach(() => {
    process.env.AI_AGENT_URL = 'https://ai.internal.example';
    process.env.AI_AGENT_JWT_SECRET = 'test-agent-secret-at-least-32-bytes';
    global.fetch = jest.fn().mockResolvedValue(new Response('data: stream\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
    }));
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalAgentUrl === undefined) delete process.env.AI_AGENT_URL;
    else process.env.AI_AGENT_URL = originalAgentUrl;
    if (originalAgentSecret === undefined) delete process.env.AI_AGENT_JWT_SECRET;
    else process.env.AI_AGENT_JWT_SECRET = originalAgentSecret;
  });

  test('streams the response and derives identity from the authenticated API user', async () => {
    const response = await request(createApp())
      .post('/api/ai/agent')
      .send({
        userId: 'attacker-selected-user',
        messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
      });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.text).toContain('data: stream');
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe('https://ai.internal.example/api/chat');
    expect(JSON.parse(options.body).userId).toBe('signed-in-user');
    const token = options.headers.Authorization.replace('Bearer ', '');
    expect(jwt.verify(token, process.env.AI_AGENT_JWT_SECRET, {
      issuer: 'krios-api',
      audience: 'krios-ai-agent',
    }).id).toBe('signed-in-user');
  });

  test('returns a clear unavailable response when the AI service is not configured', async () => {
    delete process.env.AI_AGENT_URL;

    const response = await request(createApp())
      .post('/api/ai/agent')
      .send({ messages: [{ role: 'user', parts: [] }] });

    expect(response.status).toBe(503);
    expect(response.body.code).toBe('AI_AGENT_NOT_CONFIGURED');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('rejects a weak dedicated service secret before contacting the agent', async () => {
    process.env.AI_AGENT_JWT_SECRET = 'short-secret';

    const response = await request(createApp())
      .post('/api/ai/agent')
      .send({ messages: [{ role: 'user', parts: [] }] });

    expect(response.status).toBe(503);
    expect(response.body.code).toBe('AI_AGENT_NOT_CONFIGURED');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('rejects invalid or excessive message history before contacting the agent', async () => {
    const response = await request(createApp())
      .post('/api/ai/agent')
      .send({ messages: Array.from({ length: 51 }, () => ({ role: 'user', parts: [] })) });

    expect(response.status).toBe(400);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
