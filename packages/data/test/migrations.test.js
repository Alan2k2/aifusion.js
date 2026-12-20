import test from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryAdapter, createMigrationRunner } from '../src/index.js';

test('migration runner applies up(), reports status(), and reverts down()', async () => {
  const adapter = createInMemoryAdapter();
  const runner = createMigrationRunner({
    adapter,
    migrations: [
      {
        id: '001_seed_roles',
        name: 'Seed default roles',
        up: async (db) => db.insert('roles', { id: 'admin', label: 'Administrator' }),
        down: async (db) => db.remove('roles', 'admin')
      },
      {
        id: '002_seed_settings',
        name: 'Seed default settings',
        up: async (db) => db.insert('settings', { id: 'theme', value: 'midnight' }),
        down: async (db) => db.remove('settings', 'theme')
      }
    ]
  });

  const upRes = await runner.up();
  assert.deepEqual(upRes.executed, ['001_seed_roles', '002_seed_settings']);

  // Second up() is idempotent
  const upAgain = await runner.up();
  assert.deepEqual(upAgain.executed, []);

  const status = await runner.status();
  assert.equal(status.every((m) => m.applied), true);

  const downRes = await runner.down(1);
  assert.deepEqual(downRes.reverted, ['002_seed_settings']);
  assert.equal((await adapter.findByIds('settings', ['theme'])).length, 0);
});
