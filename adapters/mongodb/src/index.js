import crypto from 'node:crypto';
import { AifusionError, ValidationError } from '@aifusion/kernel';

const FORBIDDEN_OPERATORS = new Set(['$where', '$function', '$accumulator']);

function sanitizeFilter(where = {}) {
  const filter = {};
  for (const [k, v] of Object.entries(where)) {
    if (FORBIDDEN_OPERATORS.has(k)) {
      throw new ValidationError(`MongoDB operator "${k}" is forbidden by aifusion.js security policy.`);
    }
    if (v && typeof v === 'object' && Array.isArray(v.in)) {
      filter[k] = { $in: v.in };
    } else {
      filter[k] = v;
    }
  }
  return filter;
}

function buildProjection(select) {
  if (!select || select.length === 0) return undefined;
  const proj = {};
  for (const field of select) proj[field] = 1;
  return proj;
}

/**
 * MongoDB capability-based adapter with projection control, NoSQL operator
 * safeguards ($where/$function blocked), bounded limits, and safe aggregation.
 */
export function createMongoAdapter({ db, maxLimit = 200, maxPipelineStages = 10 } = {}) {
  if (!db || typeof db.collection !== 'function') {
    throw new AifusionError('MongoDB adapter requires a MongoDB Db instance with collection(name).', {
      code: 'ADAPTER_CONFIG_ERROR'
    });
  }

  return {
    name: 'mongodb',
    capabilities: { transactions: false, eagerLoading: true, tenantScoping: true, aggregations: true },

    async findMany(table, { where = {}, limit = 50, offset = 0, select = null } = {}) {
      const safeLimit = Math.min(maxLimit, Math.max(1, Number(limit) || 50));
      const safeOffset = Math.max(0, Number(offset) || 0);
      const filter = sanitizeFilter(where);
      const projection = buildProjection(select);

      const cursor = db.collection(table).find(filter, projection ? { projection } : undefined);
      return cursor.skip(safeOffset).limit(safeLimit).toArray();
    },

    async findByIds(table, ids, { tenantId = null, select = null } = {}) {
      if (!ids.length) return [];
      const filter = { id: { $in: ids.slice(0, maxLimit) } };
      if (tenantId) filter.tenantId = tenantId;
      const projection = buildProjection(select);
      return db.collection(table).find(filter, projection ? { projection } : undefined).toArray();
    },

    async insert(table, record) {
      const doc = { ...record, id: record.id || crypto.randomUUID(), createdAt: new Date().toISOString() };
      await db.collection(table).insertOne(doc);
      return doc;
    },

    async update(table, id, patch) {
      const safePatch = { ...patch, updatedAt: new Date().toISOString() };
      const res = await db.collection(table).findOneAndUpdate(
        { id },
        { $set: safePatch },
        { returnDocument: 'after' }
      );
      return res?.value ?? res ?? null;
    },

    async remove(table, id) {
      const res = await db.collection(table).deleteOne({ id });
      return (res?.deletedCount || 0) > 0;
    },

    async safeAggregate(table, pipeline = [], { tenantId = null, limit = 100 } = {}) {
      if (!Array.isArray(pipeline) || pipeline.length > maxPipelineStages) {
        throw new ValidationError(`Aggregation pipeline cannot exceed ${maxPipelineStages} stages.`);
      }
      for (const stage of pipeline) {
        for (const key of Object.keys(stage || {})) {
          if (FORBIDDEN_OPERATORS.has(key) || key === '$out' || key === '$merge') {
            throw new ValidationError(`Aggregation stage "${key}" is forbidden.`);
          }
        }
      }
      const guarded = [];
      if (tenantId) guarded.push({ $match: { tenantId } });
      guarded.push(...pipeline);
      guarded.push({ $limit: Math.min(maxLimit, Math.max(1, Number(limit) || 100)) });
      return db.collection(table).aggregate(guarded).toArray();
    },

    async transaction(fn) {
      // Fallback execution when replica set sessions aren't configured
      return fn();
    },

    async healthCheck() {
      if (typeof db.command === 'function') {
        await db.command({ ping: 1 });
      }
      return { ok: true, adapter: 'mongodb' };
    }
  };
}
