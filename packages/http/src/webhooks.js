import crypto from 'node:crypto';
import { AuthorizationError, ValidationError } from '@aifusion/kernel';

/**
 * Signs an outbound webhook payload using HMAC-SHA256 with a Unix timestamp.
 * Format: `t=<unix_seconds>,v1=<hex_signature>`
 */
export function signWebhookPayload(payload, secret, timestamp = Math.floor(Date.now() / 1000)) {
  if (!secret) throw new ValidationError('Webhook signing requires a non-empty secret.');
  const rawBody = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const sig = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return {
    timestamp,
    rawBody,
    signature: `t=${timestamp},v1=${sig}`
  };
}

/**
 * Verifies an inbound webhook HMAC-SHA256 signature with replay-window protection
 * and constant-time comparison.
 */
export function verifyWebhookSignature({
  rawBody,
  signatureHeader,
  secret,
  toleranceSeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000)
}) {
  if (!secret) {
    throw new ValidationError('Webhook verification requires a configured secret.');
  }
  if (!signatureHeader || typeof signatureHeader !== 'string') {
    throw new AuthorizationError('Missing webhook signature header.', {
      code: 'WEBHOOK_SIGNATURE_MISSING'
    });
  }

  const parts = Object.fromEntries(
    signatureHeader
      .split(',')
      .map((p) => p.trim().split('='))
      .filter(([k, v]) => k && v)
  );

  const ts = Number(parts.t);
  const providedSig = parts.v1;

  if (!Number.isFinite(ts) || !providedSig) {
    throw new AuthorizationError('Malformed webhook signature header.', {
      code: 'WEBHOOK_SIGNATURE_INVALID'
    });
  }

  if (Math.abs(nowSeconds - ts) > toleranceSeconds) {
    throw new AuthorizationError('Webhook signature timestamp outside allowed replay window.', {
      code: 'WEBHOOK_TIMESTAMP_EXPIRED'
    });
  }

  const bodyStr = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody ?? '');
  const expected = crypto.createHmac('sha256', secret).update(`${ts}.${bodyStr}`).digest('hex');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new AuthorizationError('Invalid webhook signature.', {
      code: 'WEBHOOK_SIGNATURE_INVALID'
    });
  }

  return { verified: true, timestamp: ts };
}
