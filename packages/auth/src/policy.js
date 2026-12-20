import { AuthenticationError, AuthorizationError } from '@aifusion/kernel';

function matchesPermission(granted, required) {
  if (granted === '*' || granted === required) return true;
  if (granted.endsWith(':*')) {
    const prefix = granted.slice(0, -1);
    return required.startsWith(prefix);
  }
  return false;
}

export function createPolicyEngine(options = {}) {
  const { roles = {}, abacRules = {} } = options;

  function evaluate(user, tenant, permission, resource = null) {
    if (!user) {
      return { allowed: false, reason: 'unauthenticated' };
    }

    // Tenant isolation check when resource carries tenantId
    if (resource && resource.tenantId && tenant && resource.tenantId !== tenant) {
      return { allowed: false, reason: 'tenant_mismatch' };
    }

    const userPermissions = new Set(user.permissions || []);
    const userRoles = Array.isArray(user.roles) ? user.roles : user.role ? [user.role] : [];
    for (const role of userRoles) {
      for (const perm of roles[role] || []) {
        userPermissions.add(perm);
      }
    }

    let roleAllowed = false;
    for (const granted of userPermissions) {
      if (matchesPermission(granted, permission)) {
        roleAllowed = true;
        break;
      }
    }

    if (!roleAllowed) {
      return { allowed: false, reason: 'missing_permission' };
    }

    const abacCheck = abacRules[permission];
    if (typeof abacCheck === 'function' && resource !== null) {
      const passed = Boolean(abacCheck(user, resource, { tenant }));
      if (!passed) {
        return { allowed: false, reason: 'abac_denied' };
      }
    }

    return { allowed: true, reason: 'ok' };
  }

  function forContext({ user = null, tenant = null, audit = null, traceId = null } = {}) {
    return Object.freeze({
      user,
      tenant,
      isAuthenticated: Boolean(user),

      requireAuthenticated() {
        if (!user) {
          audit?.record({
            action: 'auth.unauthenticated',
            outcome: 'denied',
            actor: 'anonymous',
            tenantId: tenant,
            traceId
          });
          throw new AuthenticationError('Authentication required.', { traceId });
        }
        return user;
      },

      can(permission, resource = null) {
        return evaluate(user, tenant, permission, resource).allowed;
      },

      async require(permission, resource = null) {
        const result = evaluate(user, tenant, permission, resource);
        if (!result.allowed) {
          audit?.record({
            action: 'auth.denied',
            outcome: 'denied',
            actor: user?.id || 'anonymous',
            tenantId: tenant,
            traceId,
            resource: permission,
            metadata: { reason: result.reason }
          });

          if (result.reason === 'unauthenticated') {
            throw new AuthenticationError('Authentication required.', { traceId });
          }

          throw new AuthorizationError(`Permission "${permission}" denied (${result.reason}).`, {
            traceId,
            details: { permission, reason: result.reason }
          });
        }
        return true;
      }
    });
  }

  return { evaluate, forContext };
}
