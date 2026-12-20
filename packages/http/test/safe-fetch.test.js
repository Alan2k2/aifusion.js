import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthorizationError } from '@aifusion/kernel';
import { createSafeFetch } from '../src/index.js';

test('createSafeFetch blocks SSRF to localhost, loopback, cloud metadata, and disallowed protocols', async () => {
  const safeFetch = createSafeFetch({
    fetchImpl: async () => ({ ok: true, status: 200 })
  });

  await assert.rejects(() => safeFetch('http://127.0.0.1:8080/admin'), AuthorizationError);
  await assert.rejects(() => safeFetch('http://169.254.169.254/latest/meta-data/'), AuthorizationError);
  await assert.rejects(() => safeFetch('http://localhost:3000/secret'), AuthorizationError);
  await assert.rejects(() => safeFetch('file:///etc/passwd'), AuthorizationError);
});

test('createSafeFetch enforces URL host allowlist', async () => {
  const safeFetch = createSafeFetch({
    allowedHosts: ['api.trusted.example'],
    allowPrivateNetwork: true,
    fetchImpl: async (url) => ({ ok: true, url })
  });

  await assert.rejects(() => safeFetch('https://evil.example/steal'), AuthorizationError);
  const res = await safeFetch('https://api.trusted.example/v1/data');
  assert.equal(res.ok, true);
});
