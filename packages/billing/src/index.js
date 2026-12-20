import { AuthorizationError, BudgetExceededError, ValidationError } from '@aifusion/kernel';

/**
 * SaaS plan entitlements and metered usage quota engine.
 */
export function createBillingEngine({ plans = {}, defaultPlan = 'free' } = {}) {
  const planMap = new Map(Object.entries(plans));
  const tenantPlans = new Map(); // tenantId -> planId
  const usage = new Map(); // `${tenantId}:${metric}` -> number

  function assignPlan(tenantId, planId) {
    if (!planMap.has(planId)) {
      throw new ValidationError(`Unknown billing plan "${planId}".`);
    }
    tenantPlans.set(tenantId || 'default', planId);
  }

  function getPlan(tenantId) {
    const id = tenantPlans.get(tenantId || 'default') || defaultPlan;
    return { id, ...(planMap.get(id) || { entitlements: [], quotas: {} }) };
  }

  function hasEntitlement(tenantId, feature) {
    const plan = getPlan(tenantId);
    const list = plan.entitlements || [];
    return list.includes('*') || list.includes(feature);
  }

  function requireEntitlement(tenantId, feature) {
    if (!hasEntitlement(tenantId, feature)) {
      const plan = getPlan(tenantId);
      throw new AuthorizationError(
        `Feature "${feature}" requires a plan upgrade (current plan: "${plan.id}").`,
        { code: 'PLAN_UPGRADE_REQUIRED', details: { feature, plan: plan.id } }
      );
    }
    return true;
  }

  function recordUsage(tenantId, metric, amount = 1) {
    const tid = tenantId || 'default';
    const plan = getPlan(tid);
    const key = `${tid}:${metric}`;
    const current = usage.get(key) || 0;
    const next = current + amount;
    const limit = plan.quotas?.[metric];

    if (typeof limit === 'number' && next > limit) {
      throw new BudgetExceededError(
        `Tenant "${tid}" exceeded "${metric}" quota (${limit}) on plan "${plan.id}".`,
        { details: { metric, current, requested: amount, limit, plan: plan.id } }
      );
    }

    usage.set(key, next);
    return { metric, used: next, limit: limit ?? null, remaining: typeof limit === 'number' ? limit - next : null };
  }

  function usageSummary(tenantId) {
    const tid = tenantId || 'default';
    const plan = getPlan(tid);
    const metrics = {};
    for (const [metric, limit] of Object.entries(plan.quotas || {})) {
      const used = usage.get(`${tid}:${metric}`) || 0;
      metrics[metric] = { used, limit, remaining: Math.max(0, limit - used) };
    }
    return { tenantId: tid, plan: plan.id, entitlements: plan.entitlements || [], metrics };
  }

  return {
    assignPlan,
    getPlan,
    hasEntitlement,
    requireEntitlement,
    recordUsage,
    usageSummary
  };
}

export function billingPlugin(options = {}) {
  const engine = createBillingEngine(options);
  return {
    name: '@aifusion/billing',
    install(kernel) {
      kernel.container.value('billing.engine', engine);
      kernel.extendContext((_k, overrides) => {
        const tenantId = overrides.tenant || 'default';
        return {
          billing: {
            plan: () => engine.getPlan(tenantId),
            hasEntitlement: (f) => engine.hasEntitlement(tenantId, f),
            requireEntitlement: (f) => engine.requireEntitlement(tenantId, f),
            recordUsage: (metric, amt) => engine.recordUsage(tenantId, metric, amt),
            summary: () => engine.usageSummary(tenantId)
          }
        };
      });
    }
  };
}
