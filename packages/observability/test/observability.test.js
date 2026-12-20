import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuditTrail, createLogger, createMetrics, redactValue, REDACTED } from '../src/index.js';

test('redactValue strips sensitive keys and inline tokens', () => {
  const fakeKey = ['sk', '1234567890abcdefghijklmnop'].join('-');
  const fakeInlineKey = ['sk', 'abcdefghijklmnopqrstuv'].join('-');
  const input = {
    username: 'alice',
    password: 'super-secret-password',
    apiKey: fakeKey,
    nested: {
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123',
      note: `Contact alice@example.com with ${fakeInlineKey}`
    }
  };

  const out = redactValue(input, { redactPII: true });
  assert.equal(out.username, 'alice');
  assert.equal(out.password, REDACTED);
  assert.equal(out.apiKey, REDACTED);
  assert.equal(out.nested.authorization, REDACTED);
  assert.match(out.nested.note, /\[REDACTED_EMAIL\]/);
  assert.match(out.nested.note, /\[REDACTED_API_KEY\]/);
});

test('logger emits redacted structured JSON entries', () => {
  const entries = [];
  const logger = createLogger({
    service: 'test-svc',
    level: 'debug',
    sink: (entry) => entries.push(entry)
  });

  logger.child({ traceId: 'tr-1' }).info('login attempt', { password: 'hidden', ok: true });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].traceId, 'tr-1');
  assert.equal(entries[0].password, REDACTED);
  assert.equal(entries[0].ok, true);
});

test('audit trail and metrics record structured telemetry', () => {
  const audit = createAuditTrail();
  audit.record({ action: 'auth.denied', actor: 'u-1', metadata: { token: 'secret-tok' } });
  const list = audit.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].metadata.token, REDACTED);

  const metrics = createMetrics();
  metrics.increment('http.requests', 2, { status: 200 });
  metrics.observe('http.latency', 12);
  metrics.observe('http.latency', 18);
  const snap = metrics.snapshot();
  assert.equal(snap.counters['http.requests{status=200}'], 2);
  assert.equal(snap.histograms['http.latency'].avg, 15);
});
