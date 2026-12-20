import crypto from 'node:crypto';
import { redactValue } from './redact.js';

export function createAuditTrail(options = {}) {
  const { sink = null, logger = null, maxBuffer = 1000 } = options;
  const events = [];

  function record(event) {
    const entry = Object.freeze({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      action: event.action,
      outcome: event.outcome || 'success',
      actor: event.actor || 'anonymous',
      tenantId: event.tenantId || null,
      traceId: event.traceId || null,
      resource: event.resource || null,
      metadata: redactValue(event.metadata || {})
    });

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

  return {
    record,
    list: () => [...events],
    clear: () => {
      events.length = 0;
    }
  };
}
