import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeatureFlags } from '../src/index.js';

test('feature flags support booleans, tenant/role targeting, deterministic rollouts, and predicates', () => {
  const flags = createFeatureFlags({
    darkMode: true,
    disabledFlag: false,
    betaAi: { tenants: ['tenant-vip'], roles: ['admin'] },
    fullRollout: { rollout: 100 },
    zeroRollout: { rollout: 0 },
    gradual: { rollout: 50 },
    proOnly: (ctx) => ctx.user?.tier === 'pro'
  });

  assert.equal(flags.isEnabled('darkMode'), true);
  assert.equal(flags.isEnabled('disabledFlag'), false);
  assert.equal(flags.isEnabled('unknown'), false);

  assert.equal(flags.isEnabled('betaAi', { tenant: 'tenant-vip' }), true);
  assert.equal(flags.isEnabled('betaAi', { user: { role: 'admin' } }), true);
  assert.equal(flags.isEnabled('betaAi', { tenant: 'tenant-free', user: { role: 'viewer' } }), false);

  assert.equal(flags.isEnabled('fullRollout', { user: { id: 'u1' } }), true);
  assert.equal(flags.isEnabled('zeroRollout', { user: { id: 'u1' } }), false);

  // Deterministic rollout for the same user
  const first = flags.isEnabled('gradual', { user: { id: 'user-42' } });
  const second = flags.isEnabled('gradual', { user: { id: 'user-42' } });
  assert.equal(first, second);

  assert.equal(flags.isEnabled('proOnly', { user: { tier: 'pro' } }), true);
  assert.equal(flags.isEnabled('proOnly', { user: { tier: 'free' } }), false);
});
