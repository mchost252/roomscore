/**
 * Admin utility: unblock an email that was previously used by a deleted account.
 * Usage: node scripts/unblock-email.js user@example.com
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

const { prisma } = require('../config/database');
const { hashEmail, normalizeEmail } = require('../utils/deletedAccountEmail');

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error('Usage: node scripts/unblock-email.js <email>');
    process.exit(1);
  }

  const normalized = normalizeEmail(email);
  const emailHash = hashEmail(normalized);

  try {
    const deleted = await prisma.deletedAccountEmail.findUnique({ where: { emailHash } });
    if (!deleted) {
      console.log('No blocked record found for this email.');
      return;
    }

    await prisma.deletedAccountEmail.delete({ where: { emailHash } });
    console.log('Email unblocked successfully.');
  } catch (error) {
    console.error('Failed to unblock email:', error.message);
    process.exitCode = 1;
  } finally {
    await prisma.();
  }
}

main();