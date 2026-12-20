const SENSITIVE_KEY_PATTERN =
  /^(password|passwd|pwd|secret|token|access_?token|refresh_?token|api_?key|authorization|cookie|set-cookie|private_?key|client_?secret|session_?id|ssn|credit_?card)$/i;

const INLINE_SECRET_PATTERNS = [
  { pattern: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, replacement: 'Bearer [REDACTED]' },
  { pattern: /\bsk-[A-Za-z0-9]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: '[REDACTED_TOKEN]' },
  { pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replacement: '[REDACTED_JWT]' }
];

const PII_PATTERNS = [
  { pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replacement: '[REDACTED_EMAIL]' },
  { pattern: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: '[REDACTED_SSN]' }
];

export const REDACTED = '[REDACTED]';

/**
 * Redacts secrets (and optionally PII) from strings, objects, arrays, and Errors.
 */
export function redactValue(value, options = {}) {
  const { redactPII = false, seen = new WeakSet() } = options;

  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    let sanitized = value;
    for (const { pattern, replacement } of INLINE_SECRET_PATTERNS) {
      sanitized = sanitized.replace(pattern, replacement);
    }
    if (redactPII) {
      for (const { pattern, replacement } of PII_PATTERNS) {
        sanitized = sanitized.replace(pattern, replacement);
      }
    }
    return sanitized;
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactValue(value.message, { redactPII, seen }),
      code: value.code
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, { redactPII, seen }));
  }

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = REDACTED;
    } else {
      out[key] = redactValue(val, { redactPII, seen });
    }
  }
  return out;
}
