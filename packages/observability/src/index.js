import crypto from 'node:crypto';

export { redactValue, REDACTED } from './redact.js';
export { createLogger } from './logger.js';
export { createAuditTrail } from './audit.js';
export { createMetrics } from './metrics.js';

export function createTraceId() {
  return crypto.randomUUID();
}
