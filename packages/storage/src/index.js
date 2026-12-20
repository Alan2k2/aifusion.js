import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AuthorizationError, NotFoundError, PayloadTooLargeError, ValidationError } from '@aifusion/kernel';
import { decryptAES256GCM, encryptAES256GCM } from '@aifusion/crypto';

const DEFAULT_ALLOWED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.pdf', '.txt', '.json', '.csv', '.md']);

function sanitizeFilename(name) {
  const base = path.basename(String(name || '')).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!base || base.startsWith('.')) {
    throw new ValidationError(`Invalid file name: "${name}".`);
  }
  return base;
}

/**
 * Secure object storage (in-memory or local disk) with extension allowlists,
 * size caps, SHA-256 checksums, optional AES-256-GCM encryption at rest,
 * and HMAC-SHA256 pre-signed download tokens.
 */
export function createStorage(options = {}) {
  const {
    dir = null, // null = in-memory driver; string path = local disk driver
    maxBytes = 10 * 1024 * 1024, // 10 MB
    allowedExtensions = [...DEFAULT_ALLOWED_EXTS],
    encrypt = false,
    encryptionKey = crypto.randomBytes(32),
    signingSecret = crypto.randomBytes(32).toString('hex')
  } = options;

  const allowedSet = new Set(allowedExtensions.map((e) => e.toLowerCase()));
  const memoryObjects = new Map();
  const absDir = dir ? path.resolve(dir) : null;
  if (absDir) fs.mkdirSync(absDir, { recursive: true });

  async function put({ filename, content, contentType = 'application/octet-stream', tenantId = 'default' }) {
    const safeName = sanitizeFilename(filename);
    const ext = path.extname(safeName).toLowerCase();
    if (allowedSet.size > 0 && !allowedSet.has(ext)) {
      throw new AuthorizationError(`File extension "${ext}" is not permitted by storage policy.`, {
        code: 'STORAGE_EXTENSION_BLOCKED'
      });
    }

    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
    if (buf.length > maxBytes) {
      throw new PayloadTooLargeError(`File "${safeName}" (${buf.length} bytes) exceeds maxBytes (${maxBytes}).`);
    }

    const id = `${crypto.randomBytes(8).toString('hex')}-${safeName}`;
    const key = `${tenantId}/${id}`;
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

    let storedData = buf;
    let encryptedEnvelope = null;

    if (encrypt) {
      encryptedEnvelope = encryptAES256GCM(buf.toString('base64'), encryptionKey, key);
      storedData = Buffer.from(JSON.stringify(encryptedEnvelope), 'utf8');
    }

    if (absDir) {
      const target = path.resolve(absDir, `${tenantId}_${id}`);
      if (!target.startsWith(absDir)) throw new AuthorizationError('Path traversal blocked.');
      fs.writeFileSync(target, storedData);
    } else {
      memoryObjects.set(key, storedData);
    }

    const meta = {
      key,
      filename: safeName,
      contentType,
      size: buf.length,
      sha256,
      encrypted: Boolean(encrypt),
      tenantId,
      storedAt: new Date().toISOString()
    };

    memoryObjects.set(`__meta:${key}`, meta);
    return meta;
  }

  async function get(key) {
    const meta = memoryObjects.get(`__meta:${key}`);
    let raw = null;
    if (absDir && meta) {
      const [, id] = key.split('/');
      const target = path.resolve(absDir, `${meta.tenantId}_${id}`);
      if (fs.existsSync(target)) raw = fs.readFileSync(target);
    } else {
      raw = memoryObjects.get(key) || null;
    }

    if (!raw || !meta) {
      throw new NotFoundError(`Stored object "${key}" not found.`);
    }

    let content = raw;
    if (meta.encrypted) {
      const envelope = JSON.parse(raw.toString('utf8'));
      const b64 = decryptAES256GCM(envelope, encryptionKey, key);
      content = Buffer.from(b64, 'base64');
    }

    return { ...meta, content };
  }

  async function remove(key) {
    const meta = memoryObjects.get(`__meta:${key}`);
    if (absDir && meta) {
      const [, id] = key.split('/');
      const target = path.resolve(absDir, `${meta.tenantId}_${id}`);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    }
    memoryObjects.delete(key);
    return memoryObjects.delete(`__meta:${key}`);
  }

  function signDownloadToken(key, { expiresInSeconds = 300 } = {}) {
    const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
    const payload = `${key}|${exp}`;
    const sig = crypto.createHmac('sha256', signingSecret).update(payload).digest('base64url');
    return Buffer.from(`${payload}|${sig}`).toString('base64url');
  }

  function verifyDownloadToken(token) {
    try {
      const decoded = Buffer.from(String(token), 'base64url').toString('utf8');
      const [key, expStr, sig] = decoded.split('|');
      const exp = Number(expStr);
      if (!key || !Number.isFinite(exp) || !sig) return null;
      if (Math.floor(Date.now() / 1000) > exp) return null;
      const expected = crypto.createHmac('sha256', signingSecret).update(`${key}|${expStr}`).digest('base64url');
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      return { key, exp };
    } catch {
      return null;
    }
  }

  return { put, get, remove, signDownloadToken, verifyDownloadToken };
}

export function storagePlugin(options = {}) {
  const storage = createStorage(options);
  return {
    name: '@aifusion/storage',
    install(kernel) {
      kernel.container.value('storage.engine', storage);
      kernel.extendContext((_k, overrides) => ({
        storage: {
          put: (opts) => storage.put({ tenantId: overrides.tenant || 'default', ...opts }),
          get: storage.get,
          remove: storage.remove,
          signDownloadToken: storage.signDownloadToken,
          verifyDownloadToken: storage.verifyDownloadToken
        }
      }));
    }
  };
}
