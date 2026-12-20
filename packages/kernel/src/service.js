import { normalizeError } from './errors.js';

/**
 * Defines a named application service — the single place for business use cases
 * and transaction orchestration.
 *
 * Example:
 *   export const createOrder = service('orders.create', async (ctx, input) => { ... });
 */
export function service(name, handler) {
  if (!name || typeof name !== 'string') {
    throw new TypeError('service(name, handler) requires a non-empty string name.');
  }
  if (typeof handler !== 'function') {
    throw new TypeError(`service("${name}", handler) requires a handler function.`);
  }

  async function execute(ctx, input) {
    const start = performance.now();
    ctx?.logger?.debug('service.start', { serviceName: name });
    try {
      const result = await handler(ctx, input);
      const durationMs = Number((performance.now() - start).toFixed(2));
      ctx?.metrics?.increment('service.calls', 1, { service: name, status: 'ok' });
      ctx?.metrics?.observe('service.duration_ms', durationMs, { service: name });
      ctx?.logger?.debug('service.complete', { serviceName: name, durationMs });
      return result;
    } catch (err) {
      const normalized = normalizeError(err, ctx?.traceId || null);
      const durationMs = Number((performance.now() - start).toFixed(2));
      ctx?.metrics?.increment('service.calls', 1, { service: name, status: 'error', code: normalized.code });
      ctx?.metrics?.observe('service.duration_ms', durationMs, { service: name });
      ctx?.logger?.warn('service.error', {
        serviceName: name,
        code: normalized.code,
        durationMs
      });
      throw normalized;
    }
  }

  execute.serviceName = name;
  return execute;
}
