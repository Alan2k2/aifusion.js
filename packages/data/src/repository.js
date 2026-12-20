import { NotFoundError, QueryBudgetError } from '@aifusion/kernel';

/**
 * Request-scoped query tracker, DataLoader deduplication cache, and N+1 detector.
 */
export function createQueryTracker(options = {}) {
  const { maxQueries = 25, enforceBudget = false, logger = null } = options;
  const queries = [];
  const signatureCounts = new Map();
  const loaderCache = new Map();

  function track(signature, meta = {}) {
    queries.push({ signature, ...meta, timestamp: Date.now() });
    const count = (signatureCounts.get(signature) || 0) + 1;
    signatureCounts.set(signature, count);

    if (count === 3 && logger) {
      logger.warn('data.n_plus_one_detected', {
        signature,
        count,
        hint: 'Consider using repository .with(...) eager loading to batch relation queries.'
      });
    }

    if (enforceBudget && queries.length > maxQueries) {
      throw new QueryBudgetError(
        `Request exceeded query budget of ${maxQueries} queries (executed ${queries.length}).`,
        { details: { maxQueries, executed: queries.length, lastSignature: signature } }
      );
    }
  }

  function getCached(cacheKey) {
    return loaderCache.has(cacheKey) ? loaderCache.get(cacheKey) : undefined;
  }

  function setCached(cacheKey, value) {
    loaderCache.set(cacheKey, value);
  }

  function clearCache(prefix = null) {
    if (!prefix) {
      loaderCache.clear();
      return;
    }
    for (const k of loaderCache.keys()) {
      if (k.startsWith(prefix)) loaderCache.delete(k);
    }
  }

  function report() {
    const duplicates = [];
    for (const [sig, count] of signatureCounts.entries()) {
      if (count > 1) duplicates.push({ signature: sig, count });
    }
    return {
      totalQueries: queries.length,
      maxQueries,
      duplicates,
      hasPotentialNPlusOne: duplicates.some((d) => d.count >= 3)
    };
  }

  return { track, getCached, setCached, clearCache, report };
}

/**
 * Creates a capability-based repository suite with declared relations,
 * batched eager loading (.with(...)), tenant scoping, and transaction support.
 */
export function createDataLayer({ adapter, schemas = {} }) {
  function bindToContext(ctxOptions = {}) {
    const {
      tenantId = null,
      maxQueries = 25,
      enforceBudget = false,
      logger = null
    } = ctxOptions;

    const tracker = createQueryTracker({ maxQueries, enforceBudget, logger });
    const repos = {};

    async function hydrateRelations(schemaName, rows, relationSpecs) {
      if (!rows.length || !relationSpecs.length) return rows;
      const schema = schemas[schemaName];
      if (!schema?.relations) return rows;

      // Group nested paths e.g. 'items.product' -> { items: ['product'] }
      const grouped = new Map();
      for (const spec of relationSpecs) {
        const [head, ...rest] = spec.split('.');
        if (!grouped.has(head)) grouped.set(head, []);
        if (rest.length > 0) grouped.get(head).push(rest.join('.'));
      }

      for (const [relName, nested] of grouped.entries()) {
        const rel = schema.relations[relName];
        if (!rel) continue;

        if (rel.type === 'belongsTo') {
          const fk = rel.foreignKey;
          const uniqueIds = [...new Set(rows.map((r) => r[fk]).filter(Boolean))];
          if (uniqueIds.length === 0) continue;

          tracker.track(`batch:${rel.target}:findByIds`, { count: uniqueIds.length });
          const relatedRows = await adapter.findByIds(rel.target, uniqueIds, { tenantId });
          if (nested.length > 0) {
            await hydrateRelations(rel.target, relatedRows, nested);
          }
          const byId = new Map(relatedRows.map((r) => [r.id, r]));
          for (const row of rows) {
            row[relName] = byId.get(row[fk]) || null;
          }
        } else if (rel.type === 'hasMany') {
          const parentIds = [...new Set(rows.map((r) => r.id).filter(Boolean))];
          if (parentIds.length === 0) continue;

          tracker.track(`batch:${rel.target}:findMany:${rel.foreignKey}`, { count: parentIds.length });
          const where = { [rel.foreignKey]: { in: parentIds } };
          if (tenantId && schemas[rel.target]?.tenantScoped) {
            where.tenantId = tenantId;
          }
          const relatedRows = await adapter.findMany(rel.target, { where, limit: 1000 });
          if (nested.length > 0) {
            await hydrateRelations(rel.target, relatedRows, nested);
          }
          const groupedByParent = new Map();
          for (const child of relatedRows) {
            const pid = child[rel.foreignKey];
            if (!groupedByParent.has(pid)) groupedByParent.set(pid, []);
            groupedByParent.get(pid).push(child);
          }
          for (const row of rows) {
            row[relName] = groupedByParent.get(row.id) || [];
          }
        }
      }

      return rows;
    }

    function createRepo(name, schema = {}) {
      const table = schema.table || name;
      const tenantScoped = Boolean(schema.tenantScoped);

      function applyTenant(where = {}) {
        if (tenantScoped && tenantId) {
          return { ...where, tenantId };
        }
        return { ...where };
      }

      function buildQuery(eagerRelations = []) {
        return {
          with(...relations) {
            return buildQuery([...eagerRelations, ...relations]);
          },

          async findMany(opts = {}) {
            const where = applyTenant(opts.where);
            tracker.track(`findMany:${table}`, { where });
            const rows = await adapter.findMany(table, { ...opts, where });
            return hydrateRelations(name, rows, eagerRelations);
          },

          async findFirst(opts = {}) {
            const rows = await this.findMany({ ...opts, limit: 1, offset: 0 });
            return rows[0] || null;
          },

          async count(where = {}) {
            const scoped = applyTenant(where);
            tracker.track(`count:${table}`, { where: scoped });
            const rows = await adapter.findMany(table, { where: scoped, limit: 100_000, offset: 0 });
            return rows.length;
          },

          async exists(where = {}) {
            const found = await this.findFirst({ where });
            return Boolean(found);
          },

          async paginate({ where = {}, page = 1, pageSize = 20, select = null } = {}) {
            const safePage = Math.max(1, Number(page) || 1);
            const safePageSize = Math.min(100, Math.max(1, Number(pageSize) || 20));
            const offset = (safePage - 1) * safePageSize;
            const scoped = applyTenant(where);
            tracker.track(`paginate:${table}`, { page: safePage, pageSize: safePageSize });
            const allMatching = await adapter.findMany(table, { where: scoped, limit: 100_000, offset: 0, select });
            const total = allMatching.length;
            const pageRows = allMatching.slice(offset, offset + safePageSize);
            const items = await hydrateRelations(name, pageRows, eagerRelations);
            const totalPages = Math.max(1, Math.ceil(total / safePageSize));
            return {
              items,
              total,
              page: safePage,
              pageSize: safePageSize,
              totalPages,
              hasNext: safePage < totalPages,
              hasPrev: safePage > 1
            };
          },

          async upsert(where, data) {
            const existing = await this.findFirst({ where });
            if (existing) {
              return this.update(existing.id, data);
            }
            return this.create({ ...where, ...data });
          },

          async findById(id) {
            const cacheKey = `${table}:${tenantId || '*'}:${id}:${eagerRelations.join(',')}`;
            const cached = tracker.getCached(cacheKey);
            if (cached !== undefined) {
              return structuredClone(cached);
            }
            tracker.track(`findById:${table}`, { id });
            const rows = await adapter.findByIds(table, [id], {
              tenantId: tenantScoped ? tenantId : null
            });
            const hydrated = await hydrateRelations(name, rows, eagerRelations);
            const record = hydrated[0] || null;
            tracker.setCached(cacheKey, record);
            return record ? structuredClone(record) : null;
          },

          async requireById(id) {
            const record = await this.findById(id);
            if (!record) {
              throw new NotFoundError(`${name} with id "${id}" was not found.`);
            }
            return record;
          },

          async create(data) {
            const payload = tenantScoped && tenantId ? { ...data, tenantId } : { ...data };
            tracker.track(`insert:${table}`);
            tracker.clearCache(`${table}:`);
            return adapter.insert(table, payload);
          },

          async update(id, patch) {
            tracker.track(`update:${table}`, { id });
            tracker.clearCache(`${table}:`);
            const updated = await adapter.update(table, id, patch);
            if (!updated) throw new NotFoundError(`${name} with id "${id}" was not found.`);
            return updated;
          },

          async delete(id) {
            tracker.track(`delete:${table}`, { id });
            tracker.clearCache(`${table}:`);
            return adapter.remove(table, id);
          }
        };
      }

      return buildQuery([]);
    }

    for (const [name, schema] of Object.entries(schemas)) {
      repos[name] = createRepo(name, schema);
    }

    async function tx(fn) {
      return adapter.transaction(() => fn(repos));
    }

    return {
      repos,
      tx,
      queryReport: () => tracker.report()
    };
  }

  return { adapter, schemas, bindToContext };
}

/**
 * Kernel plugin that wires repositories, ctx.tx, and health check into the kernel.
 */
export function dataPlugin({ adapter, schemas = {}, enforceBudget = false } = {}) {
  const dataLayer = createDataLayer({ adapter, schemas });

  return {
    name: '@aifusion/data',
    install(kernel) {
      kernel.container.value('data.adapter', adapter);
      kernel.container.value('data.layer', dataLayer);

      if (typeof adapter.healthCheck === 'function') {
        kernel.registerHealthCheck(`db:${adapter.name || 'primary'}`, () => adapter.healthCheck());
      }

      kernel.extendContext((k, overrides) => {
        const bound = dataLayer.bindToContext({
          tenantId: overrides.tenant || overrides.user?.tenantId || null,
          maxQueries: overrides.budget?.maxQueries ?? 25,
          enforceBudget: enforceBudget || k.config.NODE_ENV === 'production',
          logger: k.logger
        });
        return {
          db: bound.repos,
          tx: bound.tx,
          queryReport: bound.queryReport
        };
      });
    }
  };
}
