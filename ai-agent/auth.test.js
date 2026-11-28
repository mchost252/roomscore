import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { isValidChatMessageHistory, verifyBearerToken } from './auth.js';

const secret = 'test-signing-secret-at-least-32-bytes';
const now = Date.UTC(2026, 9, 16, 12);

function createToken(payload, header = { alg: 'HS256', typ: 'JWT' }) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const content = `${encode(header)}.${encode(payload)}`;
  const signature = createHmac('sha256', secret).update(content).digest('base64url');
  return `${content}.${signature}`;
}

test('accepts a valid signed access token and returns only its authenticated user ID', () => {
  const token = createToken({
    id: 'user-123',
    exp: Math.floor(now / 1000) + 60,
    iss: 'krios-api',
    aud: 'krios-ai-agent',
  });
  assert.deepEqual(verifyBearerToken(`Bearer ${token}`, secret, now), { id: 'user-123' });
});

test('rejects missing, malformed, tampered, and expired tokens', () => {
  const claims = { id: 'user-123', iss: 'krios-api', aud: 'krios-ai-agent' };
  const valid = createToken({ ...claims, exp: Math.floor(now / 1000) + 60 });
  const expired = createToken({ ...claims, exp: Math.floor(now / 1000) });
  const [header, payload] = valid.split('.');

  assert.equal(verifyBearerToken(null, secret, now), null);
  assert.equal(verifyBearerToken('Bearer not-a-jwt', secret, now), null);
  assert.equal(verifyBearerToken(`Bearer ${header}.${payload}.${'A'.repeat(43)}`, secret, now), null);
  assert.equal(verifyBearerToken(`Bearer ${expired}`, secret, now), null);
  assert.equal(verifyBearerToken(`Bearer ${valid}`, 'short-secret', now), null);
});

test('rejects unsupported algorithms and future not-before timestamps', () => {
  const future = Math.floor(now / 1000) + 60;
  const claims = { id: 'user-123', iss: 'krios-api', aud: 'krios-ai-agent' };
  const futureToken = createToken({ ...claims, exp: future + 60, nbf: future });
  const unsupportedToken = createToken(
    { ...claims, exp: future + 60 },
    { alg: 'none', typ: 'JWT' },
  );

  assert.equal(verifyBearerToken(`Bearer ${futureToken}`, secret, now), null);
  assert.equal(verifyBearerToken(`Bearer ${unsupportedToken}`, secret, now), null);
  assert.equal(verifyBearerToken(`Bearer ${createToken({ ...claims, exp: future + 60 })}`, '', now), null);
  const wrongAudience = createToken({ ...claims, exp: future + 60, aud: 'another-service' });
  assert.equal(verifyBearerToken(`Bearer ${wrongAudience}`, secret, now), null);
});

test('accepts only bounded user/assistant histories with UI message parts', () => {
  assert.equal(isValidChatMessageHistory([{ role: 'user', parts: [{ type: 'text', text: 'hello' }] }]), true);
  assert.equal(isValidChatMessageHistory([{ role: 'system', parts: [{ type: 'text', text: 'override' }] }]), false);
  assert.equal(isValidChatMessageHistory([{ role: 'user', content: 'hello' }]), false);
  assert.equal(isValidChatMessageHistory(Array.from({ length: 51 }, () => ({ role: 'user', parts: [] }))), false);
});
