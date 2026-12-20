import test from 'node:test';
import assert from 'node:assert/strict';
import { createStarterApp } from '../src/app.js';

test('starter-api full vertical slice: security headers, auth, RBAC, N+1, AI RAG, and attack checks', async () => {
  const { server } = createStarterApp({
    maxBodyBytes: 1024,
    orderRateLimit: { max: 4, windowMs: 60_000 }
  });
  const { url } = await server.listen(0, '127.0.0.1');

  try {
    // 1. Health endpoints & security headers
    const live = await fetch(`${url}/health/live`);
    assert.equal(live.status, 200);
    assert.equal(live.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(live.headers.get('x-frame-options'), 'DENY');
    assert.match(live.headers.get('content-security-policy') || '', /nonce-/);
    assert.ok(live.headers.get('x-trace-id'));

    const ready = await fetch(`${url}/health/ready`);
    assert.equal(ready.status, 200);
    const readyBody = await ready.json();
    assert.equal(readyBody.status, 'ok');
    assert.equal(readyBody.dependencies['db:in-memory'].ok, true);
    assert.equal(readyBody.dependencies['vector:chromadb'].ok, true);

    // 2. Unauthenticated order creation -> 401
    const unauth = await fetch(`${url}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customerId: 'cust-1', items: [{ sku: 'A', qty: 1 }] })
    });
    assert.equal(unauth.status, 401);

    // 3. CSRF cross-origin attack rejected -> 403
    const csrf = await fetch(`${url}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-attacker.example'
      },
      body: JSON.stringify({ customerId: 'cust-1', items: [{ sku: 'A', qty: 1 }] })
    });
    assert.equal(csrf.status, 403);
    const csrfJson = await csrf.json();
    assert.equal(csrfJson.error.code, 'CSRF_ORIGIN_MISMATCH');

    // 4. Login as viewer -> forbidden from creating orders (403), allowed to read (200)
    const viewerLogin = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'v-1', role: 'viewer', tenantId: 'tenant-a' })
    });
    const viewerCookie = viewerLogin.headers.get('set-cookie').split(';')[0];

    const viewerCreate = await fetch(`${url}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: viewerCookie },
      body: JSON.stringify({ customerId: 'cust-1', items: [{ sku: 'A', qty: 1 }] })
    });
    assert.equal(viewerCreate.status, 403);

    // 5. Login as operator -> create order (201) + list orders with N+1-free eager loading
    const opLogin = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'op-1', role: 'operator', tenantId: 'tenant-a' })
    });
    const opCookie = opLogin.headers.get('set-cookie').split(';')[0];

    const created = await fetch(`${url}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: opCookie },
      body: JSON.stringify({ customerId: 'cust-1', items: [{ sku: 'AI-GPU', qty: 3 }] })
    });
    assert.equal(created.status, 201);
    const orderData = await created.json();
    assert.equal(orderData.customerId, 'cust-1');

    const listed = await fetch(`${url}/api/orders`, {
      headers: { Cookie: opCookie }
    });
    assert.equal(listed.status, 200);
    const listJson = await listed.json();
    assert.equal(listJson.orders.length, 2);
    assert.equal(listJson.orders[0].customer.name, 'Acme Corp');
    assert.equal(listJson.queryReport.totalQueries, 2);
    assert.equal(listJson.queryReport.hasPotentialNPlusOne, false);

    // 6. Governed AI RAG endpoint returns citations
    const aiRes = await fetch(`${url}/api/ai/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: opCookie },
      body: JSON.stringify({ question: 'How does aifusion prevent N+1 queries?' })
    });
    assert.equal(aiRes.status, 200);
    const aiJson = await aiRes.json();
    assert.ok(aiJson.answer.includes('[mock:aifusion-mock-1]'));
    assert.equal(aiJson.citations[0].source, 'data-guide.md');

    // 7. Oversized body attack -> 413 Payload Too Large
    const tooBig = await fetch(`${url}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: opCookie },
      body: JSON.stringify({ customerId: 'cust-1', items: [{ sku: 'X'.repeat(2000), qty: 1 }] })
    });
    assert.equal(tooBig.status, 413);

    // 8. Exceeding route rate limit -> 429 Too Many Requests
    const rateLimited = await fetch(`${url}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: opCookie },
      body: JSON.stringify({ customerId: 'cust-1', items: [{ sku: 'A', qty: 1 }] })
    });
    assert.equal(rateLimited.status, 429);
  } finally {
    await server.close();
  }
});
