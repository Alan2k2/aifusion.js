import { createTraceId } from '@aifusion/observability';

/**
 * Creates an immutable request/execution context shared across HTTP,
 * services, jobs, and AI tools.
 */
export function createContext(options = {}) {
  const {
    kernel = null,
    traceId = createTraceId(),
    user = null,
    tenant = user?.tenantId || null,
    locale = 'en',
    featureFlags = {},
    budget = { maxTokens: 4096, maxCostUsd: 0.25, maxQueries: 25 },
    logger = kernel?.logger,
    audit = kernel?.audit,
    metrics = kernel?.metrics,
    auth = null,
    tx = null,
    db = null,
    ai = null,
    nonce = null,
    extra = {}
  } = options;

  const scopedLogger = logger ? logger.child({ traceId, tenantId: tenant }) : null;

  const ctx = {
    traceId,
    user: user ? Object.freeze({ ...user }) : null,
    tenant,
    locale,
    featureFlags: Object.freeze({ ...featureFlags }),
    budget: Object.freeze({ ...budget }),
    nonce,
    logger: scopedLogger,
    metrics,
    audit: {
      record(event) {
        if (!audit) return null;
        return audit.record({
          actor: user?.id || 'anonymous',
          tenantId: tenant,
          traceId,
          ...event
        });
      }
    },
    resolve: (token) => kernel?.container.resolve(token),
    auth,
    tx,
    db,
    ai,
    ...extra
  };

  return Object.freeze(ctx);
}
