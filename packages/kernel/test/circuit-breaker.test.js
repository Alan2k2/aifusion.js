import test from 'node:test';
import assert from 'node:assert/strict';
import { createCircuitBreaker } from '../src/index.js';

test('circuit breaker transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED', async () => {
  const transitions = [];
  const breaker = createCircuitBreaker({
    name: 'ai-provider',
    failureThreshold: 2,
    resetTimeoutMs: 30,
    onStateChange: (e) => transitions.push(`${e.from}->${e.to}`)
  });

  await assert.rejects(() => breaker.execute(async () => { throw new Error('fail-1'); }));
  assert.equal(breaker.state(), 'CLOSED');

  await assert.rejects(() => breaker.execute(async () => { throw new Error('fail-2'); }));
  assert.equal(breaker.state(), 'OPEN');

  // Fails fast while OPEN
  await assert.rejects(
    () => breaker.execute(async () => 'should-not-run'),
    (err) => err.code === 'CIRCUIT_OPEN' && err.statusCode === 503
  );

  // Wait for reset window -> recovers to CLOSED
  await new Promise((r) => setTimeout(r, 40));
  const result = await breaker.execute(async () => 'recovered');
  assert.equal(result, 'recovered');
  assert.equal(breaker.state(), 'CLOSED');
  assert.deepEqual(transitions, ['CLOSED->OPEN', 'OPEN->HALF_OPEN', 'HALF_OPEN->CLOSED']);
});
