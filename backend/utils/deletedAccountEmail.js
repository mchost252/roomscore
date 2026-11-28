/**
 * Deleted-account email blocklist.
 *
 * When a user deletes their account their email is recorded here, so it cannot be
 * used to register or sign in again until an admin lifts the block
 * (`node scripts/unblock-email.js <email>`).
 *
 * Only an HMAC-SHA256 of the normalized email is stored, never the address itself,
 * so this table does not keep personal data about people who asked to be deleted.
 * The HMAC key is DELETED_EMAIL_HMAC_SECRET; JWT_SECRET is the fallback. Changing
 * that key invalidates every stored hash, so set a dedicated, stable value in
 * production.
 *
 * Normalization is trim + lowercase only. Provider aliases (Gmail dots, "+tag")
 * are not collapsed, so a determined user can still register an alias. Collapsing
 * them risks blocking unrelated people; that trade-off is intentional.
 */
const crypto = require('crypto');
const { prisma } = require('../config/database');

const BLOCKED_CODE = 'ACCOUNT_EMAIL_BLOCKED';
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || 'krios-management@gmail.com';

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

function hmacSecret() {
  const secret = process.env.DELETED_EMAIL_HMAC_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('DELETED_EMAIL_HMAC_SECRET (or JWT_SECRET) must be set to block deleted-account emails');
  }
  return secret;
}

const hashEmail = (email) =>
  crypto.createHmac('sha256', hmacSecret()).update(normalizeEmail(email)).digest('hex');

/** Fails closed: if the secret is missing this throws and the caller returns an error. */
async function isEmailBlocked(email, client = prisma) {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  const row = await client.deletedAccountEmail.findUnique({
    where: { emailHash: hashEmail(normalized) },
    select: { id: true },
  });
  return Boolean(row);
}

const blockedResponseBody = () => ({
  success: false,
  code: BLOCKED_CODE,
  message: `This email belongs to a deleted account. Contact Krios support at ${SUPPORT_EMAIL} to use it again.`,
});

module.exports = {
  BLOCKED_CODE,
  SUPPORT_EMAIL,
  normalizeEmail,
  hashEmail,
  isEmailBlocked,
  blockedResponseBody,
};
