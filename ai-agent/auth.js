import { createHmac, timingSafeEqual } from 'node:crypto';

export function isValidChatMessageHistory(messages) {
  return Array.isArray(messages) && messages.length <= 50 && messages.every(message =>
    message && typeof message === 'object' &&
    ['user', 'assistant'].includes(message.role) &&
    Array.isArray(message.parts),
  );
}

export function verifyBearerToken(authorization, secret, now = Date.now()) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32 || typeof authorization !== 'string') return null;
  const match = /^Bearer\s+([^\s]+)$/i.exec(authorization);
  if (!match) return null;

  const segments = match[1].split('.');
  if (segments.length !== 3) return null;

  try {
    const header = JSON.parse(Buffer.from(segments[0], 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(segments[1], 'base64url').toString('utf8'));
    if (header.alg !== 'HS256' || typeof payload.id !== 'string' || !payload.id) return null;
    if (payload.iss !== 'krios-api' || payload.aud !== 'krios-ai-agent') return null;
    if (typeof payload.exp !== 'number' || payload.exp <= Math.floor(now / 1000)) return null;
    if (typeof payload.nbf === 'number' && payload.nbf > Math.floor(now / 1000)) return null;

    const expected = createHmac('sha256', secret)
      .update(`${segments[0]}.${segments[1]}`)
      .digest();
    const received = Buffer.from(segments[2], 'base64url');
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
    return { id: payload.id };
  } catch {
    return null;
  }
}
