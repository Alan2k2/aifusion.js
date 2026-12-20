import test from 'node:test';
import assert from 'node:assert/strict';
import { createJobQueue } from '../src/index.js';

test('job queue executes jobs, retries transient failures, and records dead letters', async () => {
  const queue = createJobQueue({ concurrency: 2, defaultRetries: 2, backoffMs: 10 });

  let flakyAttempts = 0;
  queue.define('email.send', async ({ to }) => {
    flakyAttempts += 1;
    if (flakyAttempts === 1) throw new Error('temporary network blip');
    return { sentTo: to, attempts: flakyAttempts };
  });

  queue.define('always.fail', async () => {
    throw new Error('permanent error');
  }, { retries: 1, backoffMs: 5 });

  const okJob = queue.enqueue('email.send', { to: 'alan@example.com' });
  const result = await okJob.done;
  assert.deepEqual(result, { sentTo: 'alan@example.com', attempts: 2 });

  const badJob = queue.enqueue('always.fail', {});
  await assert.rejects(() => badJob.done, /permanent error/);

  const stats = queue.stats();
  assert.equal(stats.completed, 1);
  assert.equal(stats.deadLetters, 1);
});
