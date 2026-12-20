import crypto from 'node:crypto';
import { redactValue } from './redact.js';

function computeEntryHash(payload, prevHash) {
  return crypto
    .createHash('sha256')
    .update(`${prevHash}|${JSON.stringify(payload)}`)
    .digest('hex');
}

export function createAuditTrail(options = {}) {
  const { sink = null, logger = null, maxBuffer = 1000 } = options;
  const events = [];
  let lastHash = 'GENESIS';

  function record(event) {
    const core = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      action: event.action,
      outcome: event.outcome || 'success',
      actor: event.actor || 'anonymous',
      tenantId: event.tenantId || null,
      traceId: event.traceId || null,
      resource: event.resource || null,
      metadata: redactValue(event.metadata || {})
    };

    const prevHash = lastHash;
    const hash = computeEntryHash(core, prevHash);
    lastHash = hash;

    const entry = Object.freeze({ ...core, prevHash, hash });

    events.push(entry);
    if (events.length > maxBuffer) {
      events.shift();
    }

    if (typeof sink === 'function') {
      sink(entry);
    } else if (logger) {
      logger.info('audit.event', { audit: entry });
    }

    return entry;
  }

  /**
   * Cryptographically verifies the SHA-256 hash chain across all buffered audit events.
   */
  function verifyChain() {
    for (let i = 0; i < events.length; i += 1) {
      const entry = events[i];
      const { prevHash, hash, ...core } = entry;
      if (i > 0 && prevHash !== events[i - 1].hash) {
        return { valid: false, brokenAt: i, reason: 'prevHash_mismatch' };
      }
      const expected = computeEntryHash(core, prevHash);
      if (hash !== expected) {
        return { valid: false, brokenAt: i, reason: 'hash_mismatch' };
      }
    }
    return { valid: true, length: events.length, headHash: lastHash };
  }

  return {
    record,
    verifyChain,
    list: () => [...events],
    clear: () => {
      events.length = 0;
      lastHash = 'GENESIS';
    }
  };
}
