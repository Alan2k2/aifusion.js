import { AifusionError, ValidationError } from '@aifusion/kernel';

const SAFE_IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function assertIdentifier(name, label = 'identifier') {
  if (!SAFE_IDENTIFIER.test(name)) {
    throw new ValidationError(`Unsafe SQL ${label}: "${name}".`);
  }
  return `"${name}"`;
}

/**
 * Builds parameterized SQL queries for PostgreSQL.
 * Unsafe raw SQL requires explicit unsafeRawSql({ sql, reason, auditTag }).
 */
export function createPostgresAdapter({ pool, audit = null } = {}) {
  if (!pool || typeof pool.query !== 'function') {
    throw new AifusionError('Postgres adapter requires a pg Pool-compatible object with query(sql, params).', {
      code: 'ADAPTER_CONFIG_ERROR'
    });
  }

  return {
    name: 'postgres',
    capabilities: { transactions: true, eagerLoading: true, tenantScoping: true, rls: true },

    async findMany(table, { where = {}, limit = 50, offset = 0, select = null } = {}) {
      const tbl = assertIdentifier(table, 'table');
      const cols = select?.length ? select.map((c) => assertIdentifier(c, 'column')).join(', ') : '*';
      const params = [];
      const clauses = [];

      for (const [k, v] of Object.entries(where)) {
        const col = assertIdentifier(k, 'column');
        if (v && typeof v === 'object' && Array.isArray(v.in)) {
          params.push(v.in);
          clauses.push(`${col} = ANY($${params.length})`);
        } else {
          params.push(v);
          clauses.push(`${col} = $${params.length}`);
        }
      }

      const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      params.push(limit, offset);
      const sql = `SELECT ${cols} FROM ${tbl} ${whereSql} LIMIT $${params.length - 1} OFFSET $${params.length}`;
      const res = await pool.query(sql, params);
      return res.rows;
    },

    async findByIds(table, ids, { tenantId = null, select = null } = {}) {
      if (!ids.length) return [];
      const tbl = assertIdentifier(table, 'table');
      const cols = select?.length ? select.map((c) => assertIdentifier(c, 'column')).join(', ') : '*';
      const params = [ids];
      let sql = `SELECT ${cols} FROM ${tbl} WHERE "id" = ANY($1)`;
      if (tenantId) {
        params.push(tenantId);
        sql += ` AND "tenantId" = $2`;
      }
      const res = await pool.query(sql, params);
      return res.rows;
    },

    async insert(table, record) {
      const tbl = assertIdentifier(table, 'table');
      const keys = Object.keys(record);
      const cols = keys.map((k) => assertIdentifier(k, 'column')).join(', ');
      const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
      const values = keys.map((k) => record[k]);
      const sql = `INSERT INTO ${tbl} (${cols}) VALUES (${placeholders}) RETURNING *`;
      const res = await pool.query(sql, values);
      return res.rows[0];
    },

    async update(table, id, patch) {
      const tbl = assertIdentifier(table, 'table');
      const keys = Object.keys(patch);
      const sets = keys.map((k, i) => `${assertIdentifier(k, 'column')} = $${i + 1}`).join(', ');
      const values = [...keys.map((k) => patch[k]), id];
      const sql = `UPDATE ${tbl} SET ${sets} WHERE "id" = $${values.length} RETURNING *`;
      const res = await pool.query(sql, values);
      return res.rows[0] || null;
    },

    async remove(table, id) {
      const tbl = assertIdentifier(table, 'table');
      const res = await pool.query(`DELETE FROM ${tbl} WHERE "id" = $1`, [id]);
      return (res.rowCount || 0) > 0;
    },

    async transaction(fn, { tenantId = null } = {}) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        if (tenantId) {
          await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
        }
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    /**
     * Explicit escape hatch for raw SQL — requires audit annotation per Security Architecture.
     */
    async unsafeRawSql({ sql, params = [], reason, auditTag }) {
      if (!reason || !auditTag) {
        throw new ValidationError('unsafeRawSql requires both "reason" and "auditTag" annotations.');
      }
      audit?.record({
        action: 'db.unsafe_raw_sql',
        outcome: 'executed',
        resource: auditTag,
        metadata: { reason }
      });
      const res = await pool.query(sql, params);
      return res.rows;
    },

    async healthCheck() {
      await pool.query('SELECT 1');
      return { ok: true, adapter: 'postgres' };
    }
  };
}
