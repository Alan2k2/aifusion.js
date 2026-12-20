import { createAuditTrail, createLogger, createMetrics } from '@aifusion/observability';
import { defineConfig } from './config.js';
import { createContainer } from './container.js';
import { createContext } from './context.js';

export function createKernel(options = {}) {
  const startedAt = performance.now();
  const name = options.name || 'aifusion-app';
  const config = options.config || defineConfig(options.configSchema, { env: options.env });
  const logger = options.logger || createLogger({ service: name, level: config.LOG_LEVEL });
  const audit = options.audit || createAuditTrail({ logger });
  const metrics = options.metrics || createMetrics();
  const container = createContainer();

  const bootHooks = [];
  const shutdownHooks = [];
  const contextExtenders = [];
  const healthChecks = new Map();

  let state = 'created';
  let bootDurationMs = 0;

  container.value('config', config);
  container.value('logger', logger);
  container.value('audit', audit);
  container.value('metrics', metrics);

  const kernel = {
    name,
    config,
    logger,
    audit,
    metrics,
    container,

    get state() {
      return state;
    },

    get bootDurationMs() {
      return bootDurationMs;
    },

    use(plugin) {
      if (typeof plugin === 'function') {
        plugin(kernel);
      } else if (plugin && typeof plugin.install === 'function') {
        plugin.install(kernel);
      } else {
        throw new TypeError('Kernel plugin must be a function or an object with an install(kernel) method.');
      }
      return kernel;
    },

    onBoot(fn) {
      bootHooks.push(fn);
      return kernel;
    },

    onShutdown(fn) {
      shutdownHooks.push(fn);
      return kernel;
    },

    extendContext(fn) {
      contextExtenders.push(fn);
      return kernel;
    },

    registerHealthCheck(checkName, fn) {
      healthChecks.set(checkName, fn);
      return kernel;
    },

    async boot() {
      if (state === 'running') return kernel;
      state = 'booting';
      for (const hook of bootHooks) {
        await hook(kernel);
      }
      state = 'running';
      bootDurationMs = Number((performance.now() - startedAt).toFixed(2));
      logger.info('kernel.booted', {
        env: config.NODE_ENV,
        securityMode: config.SECURITY_MODE,
        bootDurationMs
      });
      return kernel;
    },

    async shutdown(reason = 'manual') {
      if (state === 'stopped' || state === 'stopping') return;
      state = 'stopping';
      logger.info('kernel.shutdown.start', { reason });
      for (const hook of [...shutdownHooks].reverse()) {
        await hook(kernel);
      }
      state = 'stopped';
      logger.info('kernel.shutdown.complete', { reason });
    },

    async checkHealth() {
      const dependencies = {};
      let healthy = state === 'running';
      for (const [depName, checkFn] of healthChecks.entries()) {
        try {
          const result = await checkFn(kernel);
          const ok = result === undefined ? true : Boolean(result?.ok ?? result);
          dependencies[depName] = { ok, ...(typeof result === 'object' ? result : {}) };
          if (!ok) healthy = false;
        } catch (err) {
          dependencies[depName] = { ok: false, error: err.message };
          healthy = false;
        }
      }
      return {
        status: healthy ? 'ok' : 'degraded',
        state,
        bootDurationMs,
        dependencies
      };
    },

    createRequestContext(overrides = {}) {
      let extra = { ...(overrides.extra || {}) };
      for (const extender of contextExtenders) {
        const addition = extender(kernel, overrides, extra);
        if (addition && typeof addition === 'object') {
          extra = { ...extra, ...addition };
        }
      }
      return createContext({
        kernel,
        ...overrides,
        extra
      });
    }
  };

  return kernel;
}
