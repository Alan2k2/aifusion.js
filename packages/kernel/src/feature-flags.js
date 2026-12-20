import crypto from 'node:crypto';

function bucketPercent(seed) {
  const hash = crypto.createHash('sha256').update(String(seed)).digest();
  return (hash.readUInt32BE(0) % 10_000) / 100; // 0.00 - 99.99
}

/**
 * Feature flag engine supporting booleans, tenant/role targeting,
 * deterministic percentage rollouts, and custom predicates.
 */
export function createFeatureFlags(initialFlags = {}) {
  const flags = new Map(Object.entries(initialFlags));

  function isEnabled(name, ctx = {}) {
    if (!flags.has(name)) return false;
    const rule = flags.get(name);

    if (typeof rule === 'boolean') return rule;
    if (typeof rule === 'function') return Boolean(rule(ctx));

    if (rule && typeof rule === 'object') {
      if (rule.enabled === false) return false;

      if (Array.isArray(rule.tenants) && rule.tenants.length > 0) {
        if (ctx.tenant && rule.tenants.includes(ctx.tenant)) return true;
      }

      if (Array.isArray(rule.roles) && rule.roles.length > 0) {
        const userRoles = Array.isArray(ctx.user?.roles)
          ? ctx.user.roles
          : ctx.user?.role
            ? [ctx.user.role]
            : [];
        if (userRoles.some((r) => rule.roles.includes(r))) return true;
      }

      if (typeof rule.rollout === 'number') {
        if (rule.rollout <= 0) return false;
        if (rule.rollout >= 100) return true;
        const subject = ctx.user?.id || ctx.tenant || 'anonymous';
        return bucketPercent(`${name}:${subject}`) < rule.rollout;
      }

      return Boolean(rule.enabled);
    }

    return false;
  }

  function allFor(ctx = {}) {
    const out = {};
    for (const name of flags.keys()) {
      out[name] = isEnabled(name, ctx);
    }
    return out;
  }

  function set(name, rule) {
    flags.set(name, rule);
  }

  return { isEnabled, allFor, set };
}

export function featureFlagsPlugin(initialFlags = {}) {
  const engine = createFeatureFlags(initialFlags);
  return {
    name: '@aifusion/feature-flags',
    install(kernel) {
      kernel.container.value('featureFlags', engine);
      kernel.extendContext((_k, overrides) => {
        const evalCtx = { user: overrides.user || null, tenant: overrides.tenant || overrides.user?.tenantId || null };
        return {
          flags: {
            isEnabled: (name) => engine.isEnabled(name, evalCtx),
            all: () => engine.allFor(evalCtx)
          }
        };
      });
    }
  };
}
