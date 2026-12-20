export { createPolicyEngine } from './policy.js';
export { createSessionManager } from './session.js';
export { createApiKeyManager } from './api-keys.js';

/**
 * Kernel plugin that wires RBAC/ABAC policy engine and session manager into request context.
 */
export function authPlugin({ policy, sessions = null } = {}) {
  return {
    name: '@aifusion/auth',
    install(kernel) {
      if (policy) kernel.container.value('auth.policy', policy);
      if (sessions) kernel.container.value('auth.sessions', sessions);

      kernel.extendContext((k, overrides) => {
        if (!policy) return {};
        return {
          auth: policy.forContext({
            user: overrides.user || null,
            tenant: overrides.tenant || overrides.user?.tenantId || null,
            audit: k.audit,
            traceId: overrides.traceId || null
          })
        };
      });
    }
  };
}
