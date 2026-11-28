const crypto = require('crypto');

const CODE_TTL_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60 * 1000;

function secret() {
  return process.env.EMAIL_VERIFICATION_SECRET || process.env.JWT_SECRET || '';
}

function generateVerificationCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function hashVerificationCode(code) {
  return crypto
    .createHmac('sha256', secret())
    .update(String(code))
    .digest('hex');
}

function verifyCodeHash(code, expectedHash) {
  if (typeof code !== 'string' || typeof expectedHash !== 'string') return false;
  const received = Buffer.from(hashVerificationCode(code), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  if (received.length !== expected.length) return false;
  return crypto.timingSafeEqual(received, expected);
}

module.exports = {
  CODE_TTL_MS,
  MAX_ATTEMPTS,
  RESEND_COOLDOWN_MS,
  generateVerificationCode,
  hashVerificationCode,
  verifyCodeHash,
};
