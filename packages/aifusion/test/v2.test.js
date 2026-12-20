import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuthorizationError } from '@aifusion/kernel';
import aifusion, {
  createEventBus,
  createOutbox,
  createSmartCache,
  createStorage,
  defineEmailTemplate,
  z
} from '../src/index.js';

test('v2 @aifusion/events: wildcard listeners, Zod validation, and Transactional Outbox', async () => {
  const seen = [];
  const bus = createEventBus({
    schemas: { 'order.created': z.object({ id: z.string() }) }
  });
  bus.on('order.*', (evt) => seen.push(`${evt.name}:${evt.payload.id}`));

  const outbox = createOutbox({ eventBus: bus });
  outbox.stage('order.created', { id: 'o-1' });
  outbox.stage('order.shipped', { id: 'o-1' });
  assert.equal(outbox.pendingCount(), 2);
  assert.equal(seen.length, 0);

  const flushed = await outbox.flush();
  assert.equal(flushed.flushed, 2);
  assert.deepEqual(seen, ['order.created:o-1', 'order.shipped:o-1']);
});

test('v2 @aifusion/cache: LRU eviction, tag invalidation, and Stale-While-Revalidate', async () => {
  const cache = createSmartCache({ maxEntries: 2, defaultTtlMs: 50 });
  cache.set('a', 1, { tags: ['group1'] });
  cache.set('b', 2, { tags: ['group1'] });
  // Touch 'a' so 'b' becomes LRU, then insert 'c' -> evicts 'b'
  assert.equal(cache.get('a'), 1);
  cache.set('c', 3, { tags: ['group2'] });
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('c'), 3);

  assert.equal(cache.invalidateTag('group1'), 1);
  assert.equal(cache.get('a'), undefined);

  let loads = 0;
  const val1 = await cache.getOrSet('swr-key', async () => {
    loads += 1;
    return { v: loads };
  }, { ttlMs: 15, swrMs: 500 });
  assert.deepEqual(val1, { v: 1 });

  // Wait past freshUntil (15ms) into SWR window
  await new Promise((r) => setTimeout(r, 25));
  const stale = await cache.getOrSet('swr-key', async () => {
    loads += 1;
    return { v: loads };
  }, { ttlMs: 500, swrMs: 500 });
  assert.deepEqual(stale, { v: 1 }); // Served stale immediately
  await new Promise((r) => setTimeout(r, 20));
  const refreshed = cache.get('swr-key');
  assert.deepEqual(refreshed, { v: 2 }); // Background refresh updated cache
});

test('v2 @aifusion/storage: encrypted at rest, extension allowlist, and HMAC pre-signed download tokens', async () => {
  const storage = createStorage({ encrypt: true, maxBytes: 1024 });

  // Disallowed executable extension blocked
  await assert.rejects(
    () => storage.put({ filename: 'malware.exe', content: 'bad' }),
    AuthorizationError
  );

  const meta = await storage.put({
    filename: 'report.txt',
    content: 'Confidential v2 report',
    contentType: 'text/plain',
    tenantId: 't-1'
  });
  assert.equal(meta.encrypted, true);
  assert.ok(meta.sha256);

  const fetched = await storage.get(meta.key);
  assert.equal(fetched.content.toString('utf8'), 'Confidential v2 report');

  const token = storage.signDownloadToken(meta.key, { expiresInSeconds: 60 });
  const verified = storage.verifyDownloadToken(token);
  assert.equal(verified.key, meta.key);
  assert.equal(storage.verifyDownloadToken(`${token}tampered`), null);
});

test('v2 app.resource() auto-CRUD, app.loadRoutes() file routing, and XSS-safe mailer', async () => {
  const app = aifusion({
    name: 'v2-app-test',
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' }
  });

  const welcomeTpl = defineEmailTemplate({
    name: 'welcome',
    subject: 'Welcome {{name}}',
    html: '<p>Hello {{name}}!</p>'
  });

  app.enableData({ schemas: { tasks: {} } });
  app.enableEvents();
  app.enableSmartCache();
  app.enableStorage({ encrypt: true });
  app.enableMailer({ templates: [welcomeTpl] });

  const emitted = [];
  app.on('tasks.*', (evt) => emitted.push(evt.name));

  // 1-line full REST CRUD resource!
  app.resource('/api/tasks', {
    table: 'tasks',
    schema: z.object({ title: z.string().min(1) })
  });

  // File-based route loading from temp directory
  const routesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aifusion-routes-'));
  fs.mkdirSync(path.join(routesDir, 'users'));
  fs.writeFileSync(
    path.join(routesDir, 'users', '[id].mjs'),
    `export async function GET(req, res) {
      await req.mailer.send({ to: 'u@example.com', template: 'welcome', data: { name: '<script>xss</script>' } });
      res.json({ userId: req.params.id });
    }`
  );

  const mounted = await app.loadRoutes(routesDir, { prefix: '/v2' });
  assert.equal(mounted.length, 1);
  assert.equal(mounted[0].path, '/v2/users/:id');

  const { url } = await app.listen(0, '127.0.0.1');
  try {
    // Auto-CRUD POST -> GET -> PATCH -> DELETE
    const created = await (
      await fetch(`${url}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Ship v2.0' })
      })
    ).json();
    assert.equal(created.title, 'Ship v2.0');

    const listed = await (await fetch(`${url}/api/tasks`)).json();
    assert.equal(listed.total, 1);

    const updated = await (
      await fetch(`${url}/api/tasks/${created.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Shipped v2.0!' })
      })
    ).json();
    assert.equal(updated.title, 'Shipped v2.0!');

    const del = await fetch(`${url}/api/tasks/${created.id}`, { method: 'DELETE' });
    assert.equal(del.status, 204);
    assert.deepEqual(emitted, ['tasks.created', 'tasks.updated', 'tasks.deleted']);

    // File-based route + XSS-escaped email template
    const uRes = await (await fetch(`${url}/v2/users/42`)).json();
    assert.equal(uRes.userId, '42');
    const sent = app.mailer.outbox();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].html, '<p>Hello &lt;script&gt;xss&lt;/script&gt;!</p>');
  } finally {
    await app.close();
    fs.rmSync(routesDir, { recursive: true, force: true });
  }
});
