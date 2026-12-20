import test from 'node:test';
import assert from 'node:assert/strict';
import { ValidationError } from '@aifusion/kernel';
import { createMongoAdapter } from '../src/index.js';

test('MongoDB adapter blocks NoSQL injection operators and guards aggregations', async () => {
  let capturedPipeline = null;
  const mockDb = {
    collection: () => ({
      find: () => ({ skip: () => ({ limit: () => ({ toArray: async () => [] }) }) }),
      aggregate: (pipeline) => {
        capturedPipeline = pipeline;
        return { toArray: async () => [] };
      }
    })
  };

  const adapter = createMongoAdapter({ db: mockDb, maxLimit: 50 });

  await assert.rejects(
    () => adapter.findMany('users', { where: { $where: 'this.isAdmin' } }),
    ValidationError
  );

  await assert.rejects(
    () => adapter.safeAggregate('orders', [{ $out: 'stolen' }]),
    ValidationError
  );

  await adapter.safeAggregate('orders', [{ $match: { status: 'paid' } }], { tenantId: 't1', limit: 999 });
  assert.deepEqual(capturedPipeline[0], { $match: { tenantId: 't1' } });
  assert.deepEqual(capturedPipeline[capturedPipeline.length - 1], { $limit: 50 });
});
