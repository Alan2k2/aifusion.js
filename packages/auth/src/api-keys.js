import crypto from 'node:crypto';
import { ValidationError } from '@aifusion/kernel';

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/**
 * Zero-plaintext API key manager: issues prefixed keys (`aif_live_...`),
 * stores only SHA-256 hashes, supports scopes, expiration, and revocation.
 */
export function createApiKeyManager(options = {}) {
  const { prefix = 'aif_live_' } = options;
  const byHash = new Map();
  const byId = new Map();

  function issue({ name, tenantId = null, permissions = [], roles = [], expiresInMs = null } = {}) {
    if (!name) throw new ValidationError('API key requires a "name".');
    const id = crypto.randomUUID();
    const rawKey = `${prefix}${crypto.randomBytes(24).toString('base64url')}`;
    const hash = sha256Hex(rawKey);
    const expiresAt = expiresInMs ? Date.now() + expiresInMs : null;

    const record = {
      id,
      name,
      tenantId,
      permissions: [...permissions],
      roles: [...roles],
      keyPrefix: rawKey.slice(0, prefix.length + 6),
      createdAt: new Date().toISOString(),
      expiresAt,
      revoked: false,
      hash
    };

    byHash.set(hash, record);
    byId.set(id, record);

    // Raw key is returned ONCE to the caller and never stored
    return { id, name, key: rawKey, keyPrefix: record.keyPrefix, expiresAt };
  }

  function verify(rawKey) {
    if (!rawKey || typeof rawKey !== 'string') return null;
    const hash = sha256Hex(rawKey);
    const record = byHash.get(hash);
    if (!record || record.revoked) return null;
    if (record.expiresAt && Date.now() > record.expiresAt) return null;
    return {
      id: record.id,
      name: record.name,
      tenantId: record.tenantId,
      permissions: record.permissions,
      roles: record.roles
    };
  }

  function revoke(id) {
    const record = byId.get(id);
    if (!record) return false;
    record.revoked = true;
    return true;
  }

  function list() {
    return [...byId.values()].map(({ hash: _hidden, ...safe }) => safe);
  }

  return { issue, verify, revoke, list };
}
