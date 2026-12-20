import { AifusionError, ValidationError } from '@aifusion/kernel';

const SAFE_IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function assertIdent(name, label = 'identifier') {
  if (!SAFE_IDENTIFIER.test(name)) {
    throw new ValidationError(`Unsafe MySQL ${label}: "${name}".`);
  }
  return `\`${name}\``;
}

/**
 * MySQL capability-based adapter implementing parameterized `?` queries,
 * safe pagination, transactions, and audited unsafeRawSql escape hatch.
 */
export function createMySQLAdapter({ pool, audit = null } = {}) {
  if (!pool || typeof pool.execute !== 'function') {
    throw new AifusionError('MySQL adapter requires a mysql2/promise pool with execute(sql, params).', {
      code: 'ADAPTER_CONFIG_ERROR'
    });
  }

  return {
    name: 'mysql',
    capabilities: { transactions: true, eagerLoading: true, tenantScoping: true },

    async findMany(table, { where = {}, limit = 50, offset = 0, select = null } = {}) {
      const tbl = assertIdent(table, 'table');
      const cols = select?.length ? select.map((c) => assertIdent(c, 'column')).join(', ') : '*';
      const params = [];
      const clauses = [];

      for (const [k, v] of Object.entries(where)) {
        const col = assertIdent(k, 'column');
        if (v && typeof v === 'object' && Array.isArray(v.in)) {
          if (v.in.length === 0) return [];
          const placeholders = v.in.map(() => '?').join(', ');
          params.push(...v.in);
          clauses.push(`${col} IN (${placeholders})`);
        } else {
          params.push(v);
          clauses.push(`${col} = ?`);
        }
      }

      const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const safeLimit = Math.min(1000, Math.max(1, Number(limit) || 50));
      const safeOffset = Math.max(0, Number(offset) || 0);
      params.push(safeLimit, safeOffset);

      const [rows] = await pool.execute(`SELECT ${cols} FROM ${tbl} ${whereSql} LIMIT ? OFFSET ?`, params);
      return rows;
    },

    async findByIds(table, ids, { tenantId = null, select = null } = {}) {
      if (!ids.length) return [];
      const tbl = assertIdent(table, 'table');
      const cols = select?.length ? select.map((c) => assertIdent(c, 'column')).join(', ') : '*';
      const placeholders = ids.map(() => '?').join(', ');
      const params = [...ids];
      let sql = `SELECT ${cols} FROM ${tbl} WHERE \`id\` IN (${placeholders})`;
      if (tenantId) {
        params.push(tenantId);
        sql += ' AND `tenantId` = ?';
      }
      const [rows] = await pool.execute(sql, params);
      return rows;
    },

    async insert(table, record) {
      const tbl = assertIdent(table, 'table');
      const keys = Object.keys(record);
      const cols = keys.map((k) => assertIdent(k, 'column')).join(', ');
      const placeholders = keys.map(() => '?').join(', ');
      const values = keys.map((k) => record[k]);
      const [res] = await pool.execute(`INSERT INTO ${tbl} (${cols}) VALUES (${placeholders})`, values);
      return { ...record, id: record.id ?? res?.insertId };
    },

    async update(table, id, patch) {
      const tbl = assertIdent(table, 'table');
      const keys = Object.keys(patch);
      const sets = keys.map((k) => `${assertIdent(k, 'column')} = ?`).join(', ');
      const values = [...keys.map((k) => patch[k]), id];
      const [res] = await pool.execute(`UPDATE ${tbl} SET ${sets} WHERE \`id\` = ?`, values);
      if ((res?.affectedRows || 0) === 0) return null;
      return { id, ...patch };
    },

    async remove(table, id) {
      const tbl = assertIdent(table, 'table');
      const [res] = await pool.execute(`DELETE FROM ${tbl} WHERE \`id\` = ?`, [id]);
      return (res?.affectedRows || 0) > 0;
    },

    async transaction(fn) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const result = await fn(conn);
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    },

    async unsafeRawSql({ sql, params = [], reason, auditTag }) {
      if (!reason || !auditTag) {
        throw new ValidationError('unsafeRawSql requires both "reason" and "auditTag" annotations.');
      }
      audit?.record({
        action: 'db.mysql.unsafe_raw_sql',
        outcome: 'executed',
        resource: auditTag,
        metadata: { reason }
      });
      const [rows] = await pool.execute(sql, params);
      return rows;
    },

    async healthCheck() {
      await pool.execute('SELECT 1');
      return { ok: true, adapter: 'mysql' };
    }
  };
}
