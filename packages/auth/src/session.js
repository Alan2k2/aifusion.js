import crypto from 'node:crypto';
import { AuthenticationError } from '@aifusion/kernel';

export function createSessionManager(options = {}) {
  const {
    secret = crypto.randomBytes(32).toString('hex'),
    cookieName = 'aifusion_sid',
    ttlSeconds = 3600,
    secure = process.env.NODE_ENV === 'production',
    sameSite = 'Lax',
    mfaHook = null
  } = options;

  const store = new Map();

  function sign(sessionId) {
    const sig = crypto.createHmac('sha256', secret).update(sessionId).digest('base64url');
    return `${sessionId}.${sig}`;
  }

  function verifySignature(token) {
    if (!token || typeof token !== 'string' || !token.includes('.')) return null;
    const [sessionId, sig] = token.split('.');
    if (!sessionId || !sig) return null;
    const expected = crypto.createHmac('sha256', secret).update(sessionId).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
    return sessionId;
  }

  async function create(user, meta = {}) {
    if (typeof mfaHook === 'function') {
      const mfaOk = await mfaHook(user, meta);
      if (!mfaOk) {
        throw new AuthenticationError('MFA verification required.');
      }
    }
    const sessionId = crypto.randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + ttlSeconds * 1000;
    store.set(sessionId, { user, expiresAt, createdAt: Date.now() });
    const token = sign(sessionId);
    return { token, cookie: serializeCookie(token), expiresAt };
  }

  function verify(token) {
    const sessionId = verifySignature(token);
    if (!sessionId) return null;
    const record = store.get(sessionId);
    if (!record) return null;
    if (Date.now() > record.expiresAt) {
      store.delete(sessionId);
      return null;
    }
    return { sessionId, user: record.user, expiresAt: record.expiresAt };
  }

  async function rotate(token) {
    const current = verify(token);
    if (!current) {
      throw new AuthenticationError('Invalid or expired session.');
    }
    store.delete(current.sessionId);
    return create(current.user);
  }

  function revoke(token) {
    const sessionId = verifySignature(token);
    if (sessionId) {
      store.delete(sessionId);
    }
  }

  function serializeCookie(token, maxAge = ttlSeconds) {
    const parts = [
      `${cookieName}=${token}`,
      'Path=/',
      'HttpOnly',
      `SameSite=${sameSite}`,
      `Max-Age=${maxAge}`
    ];
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }

  function parseCookieHeader(header = '') {
    if (!header) return null;
    for (const part of header.split(';')) {
      const [k, ...rest] = part.trim().split('=');
      if (k === cookieName) {
        return rest.join('=');
      }
    }
    return null;
  }

  return {
    cookieName,
    create,
    verify,
    rotate,
    revoke,
    serializeCookie,
    parseCookieHeader
  };
}
