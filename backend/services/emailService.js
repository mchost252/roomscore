const logger = require('../utils/logger');

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

function isConfigured() {
  return Boolean(process.env.BREVO_API_KEY && process.env.EMAIL_FROM);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendVerificationCode({ to, username, code }) {
  if (!isConfigured()) {
    logger.warn('[Email] BREVO_API_KEY or EMAIL_FROM is not set; verification email not sent');
    return { sent: false, reason: 'not_configured' };
  }

  const safeName = escapeHtml(username || 'there');
  const safeCode = escapeHtml(code);
  const fromName = process.env.EMAIL_FROM_NAME || 'Krios';

  const htmlContent = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1f1f1f">
      <h2 style="margin:0 0 8px;font-size:22px">Verify your Krios account</h2>
      <p style="margin:0 0 20px;color:#555">Hi ${safeName}, use this code to finish signing up:</p>
      <div style="font-size:34px;font-weight:700;letter-spacing:10px;text-align:center;padding:18px 0;background:#f4f2ff;border-radius:14px;color:#5b4be0">${safeCode}</div>
      <p style="margin:20px 0 0;color:#777;font-size:14px">This code expires in 15 minutes. If you did not create a Krios account, you can ignore this email.</p>
    </div>
  `;

  const textContent = `Hi ${username || 'there'}, your Krios verification code is ${code}. It expires in 15 minutes.`;

  try {
    const response = await fetch(BREVO_ENDPOINT, {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { name: fromName, email: process.env.EMAIL_FROM },
        to: [{ email: to, name: username || undefined }],
        subject: 'Your Krios verification code',
        htmlContent,
        textContent,
      }),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      logger.error(`[Email] Brevo rejected verification email (${response.status}): ${body.slice(0, 300)}`);
      return { sent: false, reason: 'provider_error' };
    }

    return { sent: true };
  } catch (error) {
    logger.error(`[Email] Verification email failed: ${error.message}`);
    return { sent: false, reason: 'network_error' };
  }
}

module.exports = { sendVerificationCode, isConfigured };
