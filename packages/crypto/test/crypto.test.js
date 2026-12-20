import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthorizationError } from '@aifusion/kernel';
import {
  createE2EEFetch,
  createFieldEncryptor,
  generateKeyPair,
  generateSigningKeyPair,
  hashPassword,
  openE2EE,
  sealE2EE,
  signEd25519,
  verifyEd25519,
  verifyPassword
} from '../src/index.js';
import aifusion, { defineWorkflow, z } from '../../aifusion/src/index.js';

test('X25519 + HKDF-SHA256 + AES-256-GCM E2EE seals, opens, and rejects tampered ciphertext or AAD mismatch', () => {
  const bob = generateKeyPair();
  const sealed = sealE2EE({ secret: 'top-secret-42' }, bob.publicKey, { aad: '/api/vault' });

  const opened = openE2EE(sealed.envelope, bob.privateKey, { aad: '/api/vault' });
  assert.deepEqual(opened, { secret: 'top-secret-42' });

  // Wrong AAD (route replay attack) fails authentication
  assert.throws(
    () => openE2EE(sealed.envelope, bob.privateKey, { aad: '/api/other' }),
    AuthorizationError
  );

  // Tampered ciphertext fails authentication
  const tampered = { ...sealed.envelope, ct: `${sealed.envelope.ct.slice(0, -2)}AA` };
  assert.throws(() => openE2EE(tampered, bob.privateKey, { aad: '/api/vault' }), AuthorizationError);
});

test('field-level encryption supports key rotation, scrypt passwords, and Ed25519 signatures', () => {
  const enc = createFieldEncryptor({ keyId: 'k1' });
  const c1 = enc.encryptField('123-45-6789', 'tenant-a');
  assert.match(c1, /^enc:v1:k1:/);
  assert.equal(enc.decryptField(c1, 'tenant-a'), '123-45-6789');

  // Rotate to k2 — old k1 ciphertext still decrypts, new values use k2
  enc.rotateKey('k2');
  const c2 = enc.encryptField('new-secret', 'tenant-a');
  assert.match(c2, /^enc:v1:k2:/);
  assert.equal(enc.decryptField(c1, 'tenant-a'), '123-45-6789');
  assert.equal(enc.decryptField(c2, 'tenant-a'), 'new-secret');

  // scrypt password hashing
  const hash = hashPassword('CorrectHorseBatteryStaple!');
  assert.equal(verifyPassword('CorrectHorseBatteryStaple!', hash), true);
  assert.equal(verifyPassword('wrong-password', hash), false);

  // Ed25519 signatures
  const kp = generateSigningKeyPair();
  const sig = signEd25519({ id: 'evt-1' }, kp.privateKey);
  assert.equal(verifyEd25519({ id: 'evt-1' }, sig, kp.publicKey), true);
  assert.equal(verifyEd25519({ id: 'evt-TAMPERED' }, sig, kp.publicKey), false);
});

test('full E2EE HTTP transport, Threat Shield, API Keys, Saga Workflow rollback, and /_aifusion dashboard', async () => {
  const app = aifusion({
    name: 'e2ee-vault-test',
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' }
  });

  app.enableE2EE({ required: true });
  app.enableThreatShield();
  app.enableApiKeys();
  app.enableAuth({ roles: { service: ['vault:write'] } });
  app.enableDashboard('/_aifusion');

  const issuedKey = app.apiKeys.issue({
    name: 'backend-svc',
    tenantId: 'tenant-x',
    roles: ['service']
  });

  app.post(
    '/api/vault',
    { schema: { body: z.object({ secret: z.string().min(1) }) } },
    app.guard('vault:write'),
    (req, res) => {
      res.json({
        received: req.body.secret,
        wasEncrypted: req.e2ee.encrypted,
        actor: req.user?.name
      });
    }
  );

  // Saga workflow with rollback compensation
  const compensated = [];
  const orderWorkflow = defineWorkflow('order.saga', [
    {
      name: 'reserve-stock',
      run: async (_ctx, input) => ({ ...input, reserved: true }),
      compensate: async () => compensated.push('reserve-stock')
    },
    {
      name: 'charge-card',
      run: async (_ctx, input) => {
        if (input.failPayment) throw new Error('card_declined');
        return { ...input, charged: true };
      }
    }
  ]);
  app.workflow('/api/saga', orderWorkflow);

  const { url } = await app.listen(0, '127.0.0.1');
  try {
    // 1. Plaintext POST rejected when E2EE required: true -> 403
    const plain = await fetch(`${url}/api/vault`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': issuedKey.key },
      body: JSON.stringify({ secret: 'plaintext' })
    });
    assert.equal(plain.status, 403);
    assert.equal((await plain.json()).error.code, 'E2EE_REQUIRED');

    // 2. End-to-End Encrypted request & response with API Key + Zod validation!
    const e2eeFetch = createE2EEFetch({ serverUrl: url });
    const res = await e2eeFetch('/api/vault', {
      headers: { 'X-API-Key': issuedKey.key },
      body: { secret: 'classified-blueprint' }
    });
    assert.equal(res.status, 200);
    assert.equal(res.encrypted, true);
    assert.equal(res.rawEnvelope.e2ee, 'v1');
    assert.deepEqual(res.data, {
      received: 'classified-blueprint',
      wasEncrypted: true,
      actor: 'backend-svc'
    });

    // 3. Threat Shield blocks SQLi inside decrypted E2EE body too!
    const sqli = await e2eeFetch('/api/vault', {
      headers: { 'X-API-Key': issuedKey.key },
      body: { secret: "admin' UNION SELECT * FROM users--" }
    });
    assert.equal(sqli.status, 403);
    assert.equal(sqli.data.error.code, 'THREAT_DETECTED');

    // 4. Saga workflow succeeds AND rolls back cleanly on failure
    const sagaOk = await e2eeFetch('/api/saga', { body: { orderId: 'o1', failPayment: false } });
    assert.equal(sagaOk.status, 200);
    assert.equal(sagaOk.data.status, 'completed');

    const sagaFail = await e2eeFetch('/api/saga', { body: { orderId: 'o2', failPayment: true } });
    assert.equal(sagaFail.status, 422);
    assert.equal(sagaFail.data.status, 'rolled_back');
    assert.deepEqual(compensated, ['reserve-stock']);

    // 5. Live /_aifusion dashboard verifies tamper-evident audit hash chain
    const dash = await (await fetch(`${url}/_aifusion`)).json();
    assert.equal(dash.e2ee.enabled, true);
    assert.equal(dash.e2ee.required, true);
    assert.equal(dash.auditChain.valid, true);
    assert.ok(dash.auditChain.length >= 2);
  } finally {
    await app.close();
  }
});
