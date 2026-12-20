import { AifusionError } from './errors.js';

/**
 * Circuit breaker for external APIs and AI model providers.
 * Transitions: CLOSED -> OPEN (fail fast) -> HALF_OPEN (probe recovery) -> CLOSED.
 */
export function createCircuitBreaker(options = {}) {
  const {
    name = 'default',
    failureThreshold = 5,
    resetTimeoutMs = 30_000,
    onStateChange = null
  } = options;

  let currentState = 'CLOSED';
  let failures = 0;
  let successes = 0;
  let openedAt = 0;

  function transition(next) {
    if (currentState !== next) {
      const prev = currentState;
      currentState = next;
      onStateChange?.({ name, from: prev, to: next });
    }
  }

  async function execute(fn) {
    if (currentState === 'OPEN') {
      if (Date.now() - openedAt >= resetTimeoutMs) {
        transition('HALF_OPEN');
      } else {
        throw new AifusionError(`Circuit breaker "${name}" is OPEN; request rejected fast.`, {
          code: 'CIRCUIT_OPEN',
          statusCode: 503,
          hint: 'Downstream dependency is degraded. Retry after reset window.'
        });
      }
    }

    try {
      const result = await fn();
      failures = 0;
      successes += 1;
      if (currentState === 'HALF_OPEN') {
        transition('CLOSED');
      }
      return result;
    } catch (err) {
      failures += 1;
      if (currentState === 'HALF_OPEN' || failures >= failureThreshold) {
        openedAt = Date.now();
        transition('OPEN');
      }
      throw err;
    }
  }

  return {
    name,
    execute,
    state: () => currentState,
    stats: () => ({ name, state: currentState, failures, successes, failureThreshold, resetTimeoutMs }),
    reset() {
      failures = 0;
      openedAt = 0;
      transition('CLOSED');
    }
  };
}
