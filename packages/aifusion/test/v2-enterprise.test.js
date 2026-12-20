import test from 'node:test';
import assert from 'node:assert/strict';
import aifusion, { createTestClient, runSecuritySmokeSuite } from '../src/index.js';

test('v2.1 enterprise modules: @aifusion/search, @aifusion/i18n, @aifusion/billing, and @aifusion/testing', async () => {
  const app = aifusion({
    name: 'v2-enterprise-test',
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' }
  });

  app.enableThreatShield();
  app.enableSearch();
  app.enableI18n({
    defaultLocale: 'en',
    locales: {
      en: {
        greeting: 'Hello {{name}}',
        items: { zero: 'No items', one: '1 item', other: '{{count}} items' }
      },
      es: {
        greeting: 'Hola {{name}}',
        items: { zero: 'Sin artículos', one: '1 artículo', other: '{{count}} artículos' }
      }
    }
  });
  app.enableBilling({
    defaultPlan: 'free',
    plans: {
      free: { entitlements: ['search'], quotas: { apiCalls: 2 } },
      pro: { entitlements: ['search', 'ai.agents'], quotas: { apiCalls: 1000 } }
    }
  });

  app.billing.assignPlan('tenant-pro', 'pro');

  // Seed search index
  app.search.indexMany(
    'catalog',
    [
      { id: 'p1', title: 'aifusion Enterprise Engine', category: 'framework', body: 'Secure E2EE and AI agents' },
      { id: 'p2', title: 'ChromaDB Vector Adapter', category: 'adapter', body: 'Semantic RAG search with citations' },
      { id: 'p3', title: 'Postgres RLS Adapter', category: 'adapter', body: 'Parameterized SQL queries' }
    ],
    { tenantId: 'tenant-pro' }
  );

  app.get('/api/search', (req, res) => {
    const out = req.search.query('catalog', {
      q: req.query.q || '',
      facets: ['category'],
      weights: { title: 3, body: 1 },
      highlightField: 'title',
      fuzzy: true
    });
    res.json(out);
  });

  app.get('/api/hello', (req, res) => {
    res.json({
      locale: req.locale,
      greeting: req.t('greeting', { name: 'Alan' }),
      items: req.t('items', { count: Number(req.query.count ?? 2) }),
      price: req.i18n.formatCurrency(49.99, 'USD')
    });
  });

  app.post('/api/pro-agent', app.requirePlan('ai.agents'), app.meter('apiCalls', 1), (req, res) => {
    res.json({ ok: true, billing: req.billing.summary() });
  });

  app.post('/api/metered', app.meter('apiCalls', 1), (req, res) => {
    res.json({ ok: true, billing: req.billing.summary() });
  });

  app.post('/api/echo', (req, res) => res.json({ echo: req.body }));

  const client = await createTestClient(app);
  try {
    // 1. Search with fuzzy typo ("aifusin" matches "aifusion"), facets, and <mark> highlight
    const sRes = await client.get('/api/search?q=aifusin', {
      headers: { 'x-tenant-id': 'tenant-pro' }
    });
    assert.equal(sRes.status, 200);
    assert.equal(sRes.json.total, 1);
    assert.equal(sRes.json.hits[0].doc.id, 'p1');
    assert.equal(sRes.json.facets.category.framework, 1);

    // 2. i18n Accept-Language negotiation + pluralization + Intl currency
    const esRes = await client.get('/api/hello?count=1', {
      headers: { 'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8' }
    });
    assert.equal(esRes.json.locale, 'es');
    assert.equal(esRes.json.greeting, 'Hola Alan');
    assert.equal(esRes.json.items, '1 artículo');

    // 3. Billing entitlements: free tenant blocked (403), pro tenant allowed (200)
    const freeBlocked = await client.post('/api/pro-agent', {}, { headers: { 'x-tenant-id': 'tenant-free' } });
    assert.equal(freeBlocked.status, 403);
    assert.equal(freeBlocked.json.error.code, 'PLAN_UPGRADE_REQUIRED');

    const proAllowed = await client.post('/api/pro-agent', {}, { headers: { 'x-tenant-id': 'tenant-pro' } });
    assert.equal(proAllowed.status, 200);
    assert.equal(proAllowed.json.billing.plan, 'pro');

    // 4. Billing usage quota enforcement: free tenant allowed 2 calls, 3rd -> 402 BudgetExceeded
    assert.equal((await client.post('/api/metered', {}, { headers: { 'x-tenant-id': 'tenant-free' } })).status, 200);
    assert.equal((await client.post('/api/metered', {}, { headers: { 'x-tenant-id': 'tenant-free' } })).status, 200);
    const quotaHit = await client.post('/api/metered', {}, { headers: { 'x-tenant-id': 'tenant-free' } });
    assert.equal(quotaHit.status, 402);
    assert.equal(quotaHit.json.error.code, 'BUDGET_EXCEEDED');

    // 5. Automated Security Smoke Suite (CSRF, SQLi, XSS, path traversal all blocked!)
    const sec = await runSecuritySmokeSuite(client, '/api/echo');
    assert.equal(sec.allBlocked, true);
    assert.equal(sec.results.length, 4);
  } finally {
    await client.close();
  }
});
