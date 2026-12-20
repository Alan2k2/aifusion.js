import crypto from 'node:crypto';
import { AuthorizationError, RateLimitError } from '@aifusion/kernel';

export function createNonce() {
  return crypto.randomBytes(16).toString('base64');
}

export function applySecurityHeaders(res, options = {}) {
  const { nonce = createNonce(), isProduction = process.env.NODE_ENV === 'production' } = options;

  const csp =
    options.csp ||
    `default-src 'self'; script-src 'self' 'nonce-${nonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`;

  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  if (isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  }

  return nonce;
}

export function createRateLimiter(options = {}) {
  const { windowMs = 60_000, max = 100 } = options;
  const buckets = new Map();

  function check(key, routeMax = max, routeWindowMs = windowMs) {
    const now = Date.now();
    let entry = buckets.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + routeWindowMs };
      buckets.set(key, entry);
    }
    entry.count += 1;

    const remaining = Math.max(0, routeMax - entry.count);
    const allowed = entry.count <= routeMax;
    return { allowed, remaining, limit: routeMax, resetAt: entry.resetAt };
  }

  function enforce(key, res, routeLimit = {}) {
    const result = check(key, routeLimit.max ?? max, routeLimit.windowMs ?? windowMs);
    res.setHeader('X-RateLimit-Limit', String(result.limit));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAt / 1000)));

    if (!result.allowed) {
      throw new RateLimitError('Rate limit exceeded for this endpoint.');
    }
    return result;
  }

  return { check, enforce, reset: () => buckets.clear() };
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function verifyOrigin(req, allowedOrigins = []) {
  if (!MUTATING_METHODS.has(req.method)) return;
  const origin = req.headers.origin;
  if (!origin) return; // Non-browser API clients omit Origin

  const host = req.headers.host;
  const sameOriginHttp = host ? [`http://${host}`, `https://${host}`] : [];
  const permitted = new Set([...sameOriginHttp, ...allowedOrigins]);

  if (!permitted.has(origin)) {
    throw new AuthorizationError('Cross-origin mutating request rejected by CSRF origin check.', {
      code: 'CSRF_ORIGIN_MISMATCH'
    });
  }
}
