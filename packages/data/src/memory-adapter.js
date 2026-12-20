import crypto from 'node:crypto';

/**
 * Zero-config in-memory database adapter implementing the aifusion.js
 * capability-based adapter contract (for local dev, tests, and starters).
 */
export function createInMemoryAdapter(initialData = {}) {
  const tables = new Map();

  for (const [table, rows] of Object.entries(initialData)) {
    const map = new Map();
    for (const row of rows) {
      const id = row.id || crypto.randomUUID();
      map.set(id, structuredClone({ ...row, id }));
    }
    tables.set(table, map);
  }

  function getTable(table) {
    if (!tables.has(table)) {
      tables.set(table, new Map());
    }
    return tables.get(table);
  }

  function matchesWhere(row, where = {}) {
    for (const [key, val] of Object.entries(where)) {
      if (val && typeof val === 'object' && Array.isArray(val.in)) {
        if (!val.in.includes(row[key])) return false;
      } else if (row[key] !== val) {
        return false;
      }
    }
    return true;
  }

  function applySelect(row, select) {
    if (!select || select.length === 0) return structuredClone(row);
    const out = {};
    for (const field of select) {
      if (field in row) out[field] = structuredClone(row[field]);
    }
    return out;
  }

  return {
    name: 'in-memory',
    capabilities: { transactions: true, eagerLoading: true, tenantScoping: true },

    async findMany(table, { where = {}, limit = 50, offset = 0, select = null } = {}) {
      const map = getTable(table);
      const matched = [];
      for (const row of map.values()) {
        if (matchesWhere(row, where)) {
          matched.push(applySelect(row, select));
        }
      }
      return matched.slice(offset, offset + limit);
    },

    async findByIds(table, ids, { tenantId = null, select = null } = {}) {
      const map = getTable(table);
      const results = [];
      for (const id of ids) {
        const row = map.get(id);
        if (!row) continue;
        if (tenantId && row.tenantId && row.tenantId !== tenantId) continue;
        results.push(applySelect(row, select));
      }
      return results;
    },

    async insert(table, record) {
      const map = getTable(table);
      const id = record.id || crypto.randomUUID();
      const row = structuredClone({ ...record, id, createdAt: record.createdAt || new Date().toISOString() });
      map.set(id, row);
      return structuredClone(row);
    },

    async update(table, id, patch) {
      const map = getTable(table);
      const existing = map.get(id);
      if (!existing) return null;
      const updated = structuredClone({ ...existing, ...patch, id, updatedAt: new Date().toISOString() });
      map.set(id, updated);
      return structuredClone(updated);
    },

    async remove(table, id) {
      const map = getTable(table);
      return map.delete(id);
    },

    async transaction(fn) {
      // Snapshot all tables for atomic rollback on error
      const snapshot = new Map();
      for (const [name, map] of tables.entries()) {
        snapshot.set(name, new Map([...map.entries()].map(([k, v]) => [k, structuredClone(v)])));
      }
      try {
        return await fn();
      } catch (err) {
        tables.clear();
        for (const [name, map] of snapshot.entries()) {
          tables.set(name, map);
        }
        throw err;
      }
    },

    async healthCheck() {
      return { ok: true, adapter: 'in-memory', tables: tables.size };
    }
  };
}
