import { ConflictError } from '@aifusion/kernel';

/**
 * Database migration runner with lock protection to prevent unsafe deploy races.
 */
export function createMigrationRunner({ adapter, migrations = [], tableName = '_aifusion_migrations' }) {
  let locked = false;

  async function withLock(fn) {
    if (locked) {
      throw new ConflictError('A database migration is already in progress (migration lock active).');
    }
    locked = true;
    try {
      return await fn();
    } finally {
      locked = false;
    }
  }

  async function getApplied() {
    const rows = await adapter.findMany(tableName, { limit: 10_000, offset: 0 });
    return rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  }

  return {
    async status() {
      const applied = await getApplied();
      const appliedIds = new Set(applied.map((r) => r.id));
      return migrations.map((m) => ({
        id: m.id,
        name: m.name || m.id,
        applied: appliedIds.has(m.id)
      }));
    },

    async up() {
      return withLock(async () => {
        const applied = await getApplied();
        const appliedIds = new Set(applied.map((r) => r.id));
        const executed = [];

        for (const migration of migrations) {
          if (appliedIds.has(migration.id)) continue;
          await adapter.transaction(async () => {
            await migration.up(adapter);
            await adapter.insert(tableName, {
              id: migration.id,
              name: migration.name || migration.id,
              appliedAt: new Date().toISOString()
            });
          });
          executed.push(migration.id);
        }
        return { executed, totalApplied: applied.length + executed.length };
      });
    },

    async down(steps = 1) {
      return withLock(async () => {
        const applied = await getApplied();
        const toRevert = applied.slice(-Math.max(1, steps)).reverse();
        const reverted = [];

        for (const row of toRevert) {
          const migration = migrations.find((m) => m.id === row.id);
          if (!migration || typeof migration.down !== 'function') continue;
          await adapter.transaction(async () => {
            await migration.down(adapter);
            await adapter.remove(tableName, row.id);
          });
          reverted.push(row.id);
        }
        return { reverted };
      });
    }
  };
}
