import test from 'node:test';
import assert from 'node:assert/strict';
import { QueryBudgetError } from '@aifusion/kernel';
import { createDataLayer, createInMemoryAdapter } from '../src/index.js';

test('batched eager loading prevents N+1 queries for orders.with(customer)', async () => {
  const adapter = createInMemoryAdapter({
    customers: [
      { id: 'c1', name: 'Alice', tenantId: 't1' },
      { id: 'c2', name: 'Bob', tenantId: 't1' }
    ],
    orders: [
      { id: 'o1', customerId: 'c1', tenantId: 't1' },
      { id: 'o2', customerId: 'c2', tenantId: 't1' },
      { id: 'o3', customerId: 'c1', tenantId: 't1' },
      { id: 'o4', customerId: 'c2', tenantId: 't1' }
    ]
  });

  const dataLayer = createDataLayer({
    adapter,
    schemas: {
      customers: { table: 'customers', tenantScoped: true },
      orders: {
        table: 'orders',
        tenantScoped: true,
        relations: {
          customer: { type: 'belongsTo', target: 'customers', foreignKey: 'customerId' }
        }
      }
    }
  });

  const bound = dataLayer.bindToContext({ tenantId: 't1', maxQueries: 10, enforceBudget: true });
  const orders = await bound.repos.orders.with('customer').findMany();

  assert.equal(orders.length, 4);
  assert.equal(orders[0].customer.name, 'Alice');
  assert.equal(orders[1].customer.name, 'Bob');

  // Exactly 2 queries total: 1 for orders + 1 batched findByIds for customers (NOT 1 + 4 = 5!)
  const report = bound.queryReport();
  assert.equal(report.totalQueries, 2);
  assert.equal(report.hasPotentialNPlusOne, false);
});

test('DataLoader request caching deduplicates repeated findById calls', async () => {
  const adapter = createInMemoryAdapter({
    customers: [{ id: 'c1', name: 'Alice', tenantId: 't1' }]
  });
  const dataLayer = createDataLayer({ adapter, schemas: { customers: { tenantScoped: true } } });
  const bound = dataLayer.bindToContext({ tenantId: 't1' });

  const a = await bound.repos.customers.findById('c1');
  const b = await bound.repos.customers.findById('c1');
  assert.equal(a.name, 'Alice');
  assert.equal(b.name, 'Alice');
  assert.equal(bound.queryReport().totalQueries, 1);
});

test('query budget fails safely when exceeded in strict mode and transactions roll back on error', async () => {
  const adapter = createInMemoryAdapter({
    customers: [{ id: 'c1', name: 'Alice' }]
  });
  const dataLayer = createDataLayer({ adapter, schemas: { customers: {} } });

  // Budget test
  const strictBound = dataLayer.bindToContext({ maxQueries: 1, enforceBudget: true });
  await strictBound.repos.customers.findMany();
  await assert.rejects(() => strictBound.repos.customers.findMany(), QueryBudgetError);

  // Transaction rollback test
  const txBound = dataLayer.bindToContext({ maxQueries: 20 });
  await assert.rejects(
    () =>
      txBound.tx(async (tx) => {
        await tx.customers.create({ id: 'c-rollback', name: 'Should Rollback' });
        throw new Error('simulated failure');
      }),
    /simulated failure/
  );
  const rolledBack = await txBound.repos.customers.findById('c-rollback');
  assert.equal(rolledBack, null);
});
