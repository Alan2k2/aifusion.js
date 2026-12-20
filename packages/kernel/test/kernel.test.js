import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ConfigError,
  ValidationError,
  createKernel,
  defineConfig,
  service
} from '../src/index.js';

test('defineConfig rejects missing SESSION_SECRET in production', () => {
  assert.throws(
    () => defineConfig(null, { env: { NODE_ENV: 'production' } }),
    (err) => err instanceof ConfigError && err.code === 'CONFIG_ERROR'
  );
});

test('defineConfig rejects ALLOW_INSECURE_DEFAULTS=true in production', () => {
  assert.throws(
    () =>
      defineConfig(null, {
        env: {
          NODE_ENV: 'production',
          SESSION_SECRET: 'a-very-long-production-secret-key-at-least-32-chars',
          ALLOW_INSECURE_DEFAULTS: 'true'
        }
      }),
    ConfigError
  );
});

test('kernel lifecycle, DI container, immutable context, and service error normalization', async () => {
  const events = [];
  const kernel = createKernel({
    name: 'kernel-test',
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' }
  });

  kernel.container.value('greeting', 'hello');
  kernel.onBoot(() => events.push('boot'));
  kernel.onShutdown(() => events.push('shutdown'));

  await kernel.boot();
  assert.equal(kernel.state, 'running');
  assert.equal(kernel.container.resolve('greeting'), 'hello');

  const ctx = kernel.createRequestContext({ user: { id: 'u1', tenantId: 't1' } });
  assert.equal(Object.isFrozen(ctx), true);
  assert.equal(ctx.tenant, 't1');

  const failingService = service('demo.fail', async () => {
    throw new ValidationError('Bad payload');
  });

  await assert.rejects(
    () => failingService(ctx, {}),
    (err) => err.code === 'VALIDATION_ERROR' && err.traceId === ctx.traceId
  );

  await kernel.shutdown();
  assert.deepEqual(events, ['boot', 'shutdown']);
});
