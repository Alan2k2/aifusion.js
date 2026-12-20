import test from 'node:test';
import assert from 'node:assert/strict';
import aifusion, { signWebhookPayload, z } from '../src/index.js';

test('Express-style aifusion() supports app.get/post/use, res.status().json(), res.send(), data, and AI', async () => {
  const app = aifusion({
    name: 'express-style-test',
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' }
  });

  app.enableData({ schemas: { items: {} } });
  app.enableAI();

  app.use((req, res, next) => {
    res.set('X-Custom-MW', 'active');
    return next();
  });

  app.get('/hello/:name', (req, res) => {
    res.send(`Hello ${req.params.name}`);
  });

  app.post('/items', { schema: { body: z.object({ name: z.string().min(1) }) } }, async (req, res) => {
    const created = await req.db.items.create({ name: req.body.name });
    res.created(created);
  });

  app.post('/ai', async (req, res) => {
    const reply = await req.ai.chat({
      model: 'aifusion-mock-1',
      messages: [{ role: 'user', content: req.body.prompt }]
    });
    res.json(reply);
  });

  const { url } = await app.listen(0, '127.0.0.1');
  try {
    const r1 = await fetch(`${url}/hello/Alan`);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('x-custom-mw'), 'active');
    assert.equal(r1.headers.get('x-frame-options'), 'DENY');
    assert.equal(await r1.text(), 'Hello Alan');

    const r2 = await fetch(`${url}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Laptop' })
    });
    assert.equal(r2.status, 201);
    const item = await r2.json();
    assert.equal(item.name, 'Laptop');

    const r3 = await fetch(`${url}/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Hello AI' })
    });
    assert.equal(r3.status, 200);
    const aiBody = await r3.json();
    assert.match(aiBody.content, /mock:aifusion-mock-1/);
  } finally {
    await app.close();
  }
});

test('DX features: route groups, caching + invalidation, idempotency, pagination, jobs, CORS, metrics', async () => {
  const app = aifusion({
    name: 'dx-test',
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' }
  });

  app.enableCors({ origins: ['https://app.example.com'] });
  app.enableData({ schemas: { products: {} } });
  app.enableJobs();
  app.enableMetrics('/metrics');
  app.enableDocs({ docsPath: '/docs', specPath: '/openapi.json', title: 'DX Test API' });
  app.enableFlags({ betaFeature: { tenants: ['tenant-a'] } });

  const whSecret = 'whsec_aifusion_integration_test';
  app.webhook('/webhooks/test', { secret: whSecret }, (req, res) => {
    res.json({ verified: true, event: req.body.event });
  });

  app.get('/etag-demo', (req, res) => {
    res.etag({ version: 1, flag: req.flags.isEnabled('betaFeature') }, req.headers);
  });

  let bgCount = 0;
  app.job('audit.ping', async () => {
    bgCount += 1;
    return { ok: true };
  });

  let cacheComputeCount = 0;
  let chargeCount = 0;

  app.group('/api/v1', (r) => {
    r.get('/cached', app.cache({ ttlMs: 10_000, tag: 'catalog' }), (_req, res) => {
      cacheComputeCount += 1;
      res.json({ computed: cacheComputeCount });
    });

    r.post('/charge', app.idempotent(), (_req, res) => {
      chargeCount += 1;
      res.created({ chargeId: `chg_${chargeCount}` });
    });

    r.post('/products', async (req, res) => {
      const p = await req.db.products.upsert({ sku: req.body.sku }, { name: req.body.name });
      await req.jobs.enqueue('audit.ping', { sku: req.body.sku }).done;
      res.created(p);
    });

    r.get('/products', async (req, res) => {
      const page = await req.db.products.paginate({
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 2
      });
      res.json(page);
    });

    r.get('/inspect-req', (req, res) => {
      res.json({ bearer: req.bearer, cookies: req.cookies });
    });
  });

  assert.ok(app.printRoutes().some((r) => r.path === '/api/v1/products'));

  const { url } = await app.listen(0, '127.0.0.1');
  try {
    // 1. Response caching + tag invalidation
    const c1 = await fetch(`${url}/api/v1/cached`, { headers: { Origin: 'https://app.example.com' } });
    assert.equal(c1.headers.get('x-cache'), 'MISS');
    assert.equal(c1.headers.get('access-control-allow-origin'), 'https://app.example.com');
    assert.deepEqual(await c1.json(), { computed: 1 });

    const c2 = await fetch(`${url}/api/v1/cached`);
    assert.equal(c2.headers.get('x-cache'), 'HIT');
    assert.deepEqual(await c2.json(), { computed: 1 });

    app.invalidateCache('catalog');
    const c3 = await fetch(`${url}/api/v1/cached`);
    assert.equal(c3.headers.get('x-cache'), 'MISS');
    assert.deepEqual(await c3.json(), { computed: 2 });

    // 2. Idempotency-Key replay
    const p1 = await fetch(`${url}/api/v1/charge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-123' },
      body: '{}'
    });
    assert.equal(p1.status, 201);
    assert.deepEqual(await p1.json(), { chargeId: 'chg_1' });

    const p2 = await fetch(`${url}/api/v1/charge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'key-123' },
      body: '{}'
    });
    assert.equal(p2.headers.get('x-idempotent-replay'), 'true');
    assert.deepEqual(await p2.json(), { chargeId: 'chg_1' });
    assert.equal(chargeCount, 1);

    // 3. Upsert + Background job + Pagination
    for (const [sku, name] of [['S1', 'One'], ['S2', 'Two'], ['S3', 'Three']]) {
      await fetch(`${url}/api/v1/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sku, name })
      });
    }
    assert.equal(bgCount, 3);

    const page1 = await (await fetch(`${url}/api/v1/products?page=1&pageSize=2`)).json();
    assert.equal(page1.total, 3);
    assert.equal(page1.items.length, 2);
    assert.equal(page1.hasNext, true);
    assert.equal(page1.totalPages, 2);

    // 4. req.bearer & req.cookies helpers
    const insp = await (
      await fetch(`${url}/api/v1/inspect-req`, {
        headers: { Authorization: 'Bearer my-jwt-token', Cookie: 'theme=dark; lang=en' }
      })
    ).json();
    assert.equal(insp.bearer, 'my-jwt-token');
    assert.deepEqual(insp.cookies, { theme: 'dark', lang: 'en' });

    // 5. Metrics & OpenAPI 3.1 Docs endpoints
    const metricsRes = await (await fetch(`${url}/metrics`)).json();
    assert.equal(metricsRes.jobs.completed, 3);

    const spec = await (await fetch(`${url}/openapi.json`)).json();
    assert.equal(spec.openapi, '3.1.0');
    assert.ok(spec.paths['/api/v1/products']);

    const docsHtml = await (await fetch(`${url}/docs`)).text();
    assert.match(docsHtml, /DX Test API/);

    // 6. ETag 304 Not Modified + Feature Flags
    const e1 = await fetch(`${url}/etag-demo`, { headers: { 'x-tenant-id': 'tenant-a' } });
    assert.equal(e1.status, 200);
    const etag = e1.headers.get('etag');
    assert.ok(etag);
    assert.deepEqual(await e1.json(), { version: 1, flag: true });

    const e2 = await fetch(`${url}/etag-demo`, {
      headers: { 'x-tenant-id': 'tenant-a', 'if-none-match': etag }
    });
    assert.equal(e2.status, 304);

    // 7. Signed Webhook endpoint
    const signed = signWebhookPayload({ event: 'invoice.paid' }, whSecret);
    const whOk = await fetch(`${url}/webhooks/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-aifusion-signature': signed.signature
      },
      body: signed.rawBody
    });
    assert.equal(whOk.status, 200);
    assert.deepEqual(await whOk.json(), { verified: true, event: 'invoice.paid' });

    const whBad = await fetch(`${url}/webhooks/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-aifusion-signature': 't=1,v1=invalid' },
      body: signed.rawBody
    });
    assert.equal(whBad.status, 403);
  } finally {
    await app.close();
  }
});
