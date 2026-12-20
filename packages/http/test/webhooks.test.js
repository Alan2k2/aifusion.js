import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthorizationError } from '@aifusion/kernel';
import { signWebhookPayload, verifyWebhookSignature } from '../src/index.js';

test('signWebhookPayload and verifyWebhookSignature validate HMAC and block tampered/expired webhooks', () => {
  const secret = 'whsec_test_super_secret_12345';
  const payload = { event: 'order.paid', orderId: 'ord-99' };
  const now = 1_700_000_000;

  const signed = signWebhookPayload(payload, secret, now);
  const ok = verifyWebhookSignature({
    rawBody: signed.rawBody,
    signatureHeader: signed.signature,
    secret,
    nowSeconds: now + 30
  });
  assert.equal(ok.verified, true);

  // Tampered body rejected
  assert.throws(
    () =>
      verifyWebhookSignature({
        rawBody: JSON.stringify({ event: 'order.paid', orderId: 'ord-TAMPERED' }),
        signatureHeader: signed.signature,
        secret,
        nowSeconds: now + 30
      }),
    AuthorizationError
  );

  // Expired replay window rejected
  assert.throws(
    () =>
      verifyWebhookSignature({
        rawBody: signed.rawBody,
        signatureHeader: signed.signature,
        secret,
        toleranceSeconds: 60,
        nowSeconds: now + 120
      }),
    (err) => err instanceof AuthorizationError && err.code === 'WEBHOOK_TIMESTAMP_EXPIRED'
  );
});
