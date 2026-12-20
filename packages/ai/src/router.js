import { AifusionError } from '@aifusion/kernel';

/**
 * Multi-provider model router with automatic fallback chains,
 * task-based routing (fast/reasoning/code/extract), and per-tenant spend tracking.
 */
export function createModelRouter(options = {}) {
  const {
    routes = [], // Array<{ model, gateway, tasks?: string[], priority?: number }>
    fallbackOrder = null
  } = options;

  const spendByTenant = new Map(); // tenantId -> { calls, tokens, costUsd }

  function recordSpend(tenantId, usage = {}) {
    const key = tenantId || 'default';
    const cur = spendByTenant.get(key) || { calls: 0, tokens: 0, costUsd: 0 };
    cur.calls += 1;
    cur.tokens += usage.totalTokens || 0;
    cur.costUsd = Number((cur.costUsd + (usage.estimatedCostUsd || 0)).toFixed(6));
    spendByTenant.set(key, cur);
  }

  function selectCandidates(task = null, preferredModel = null) {
    let list = [...routes];
    if (preferredModel) {
      const exact = list.find((r) => r.model === preferredModel);
      if (exact) {
        return [exact, ...list.filter((r) => r.model !== preferredModel)];
      }
    }
    if (task) {
      const matching = list.filter((r) => !r.tasks || r.tasks.includes(task));
      if (matching.length > 0) list = matching;
    }
    if (Array.isArray(fallbackOrder)) {
      list.sort((a, b) => {
        const ia = fallbackOrder.indexOf(a.model);
        const ib = fallbackOrder.indexOf(b.model);
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      });
    } else {
      list.sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
    }
    return list;
  }

  async function chat(ctx, request = {}) {
    const candidates = selectCandidates(request.task, request.model);
    if (candidates.length === 0) {
      throw new AifusionError('No AI model routes configured in ModelRouter.', {
        code: 'AI_NO_ROUTES',
        statusCode: 500
      });
    }

    const errors = [];
    for (const candidate of candidates) {
      try {
        const result = await candidate.gateway.chat(ctx, {
          ...request,
          model: candidate.model
        });
        recordSpend(ctx?.tenant, result.usage);
        return {
          ...result,
          routedBy: 'model-router',
          fallbacksAttempted: errors.length
        };
      } catch (err) {
        errors.push({ model: candidate.model, error: err?.message || String(err) });
      }
    }

    throw new AifusionError('All AI model routes failed during fallback execution.', {
      code: 'AI_ALL_ROUTES_FAILED',
      statusCode: 502,
      details: { errors }
    });
  }

  return {
    chat,
    spendReport(tenantId = null) {
      if (tenantId) {
        return spendByTenant.get(tenantId) || { calls: 0, tokens: 0, costUsd: 0 };
      }
      return Object.fromEntries(spendByTenant.entries());
    }
  };
}
