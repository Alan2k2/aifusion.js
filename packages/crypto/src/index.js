import crypto from 'node:crypto';
import { AuthorizationError, ValidationError } from '@aifusion/kernel';

const HKDF_INFO = Buffer.from('aifusion.js-e2ee-v1', 'utf8');

/**
 * Generates an X25519 key pair for End-to-End Encryption (ECDH key agreement).
 */
export function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return {
    keyId: crypto.randomBytes(8).toString('hex'),
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url')
  };
}

/**
 * Derives a 256-bit symmetric key via X25519 ECDH + HKDF-SHA256.
 */
export function deriveSharedKey(myPrivateKeyB64, theirPublicKeyB64, salt = '') {
  const privKey = crypto.createPrivateKey({
    key: Buffer.from(myPrivateKeyB64, 'base64url'),
    format: 'der',
    type: 'pkcs8'
  });
  const pubKey = crypto.createPublicKey({
    key: Buffer.from(theirPublicKeyB64, 'base64url'),
    format: 'der',
    type: 'spki'
  });
  const sharedSecret = crypto.diffieHellman({ privateKey: privKey, publicKey: pubKey });
  const derived = crypto.hkdfSync(
    'sha256',
    sharedSecret,
    Buffer.from(String(salt), 'utf8'),
    HKDF_INFO,
    32
  );
  return Buffer.from(derived);
}

/**
 * Encrypts plaintext (string or JSON object) using AES-256-GCM with random 96-bit IV
 * and optional Associated Authenticated Data (AAD).
 */
export function encryptAES256GCM(plaintext, keyBuffer, aad = '') {
  const key = Buffer.isBuffer(keyBuffer) ? keyBuffer : Buffer.from(keyBuffer, 'base64url');
  if (key.length !== 32) {
    throw new ValidationError('AES-256-GCM requires a 32-byte (256-bit) key.');
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(Buffer.from(String(aad), 'utf8'));

  const data = typeof plaintext === 'string' ? plaintext : JSON.stringify(plaintext);
  const encrypted = Buffer.concat([cipher.update(data, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    alg: 'AES-256-GCM',
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    ct: encrypted.toString('base64url')
  };
}

/**
 * Decrypts an AES-256-GCM envelope and verifies authentication tag + AAD.
 */
export function decryptAES256GCM(envelope, keyBuffer, aad = '') {
  const key = Buffer.isBuffer(keyBuffer) ? keyBuffer : Buffer.from(keyBuffer, 'base64url');
  if (!envelope?.iv || !envelope?.tag || !envelope?.ct) {
    throw new ValidationError('Malformed AES-256-GCM ciphertext envelope.');
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64url'));
    if (aad) decipher.setAAD(Buffer.from(String(aad), 'utf8'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(envelope.ct, 'base64url')),
      decipher.final()
    ]);
    return decrypted.toString('utf8');
  } catch {
    throw new AuthorizationError('E2EE decryption failed: ciphertext tampered or key mismatch.', {
      code: 'E2EE_DECRYPTION_FAILED'
    });
  }
}

/**
 * Creates an E2EE envelope encrypted for a recipient's X25519 public key using
 * an ephemeral X25519 key pair (Perfect Forward Secrecy per message).
 */
export function sealE2EE(payload, recipientPublicKey, { aad = '', recipientKeyId = null } = {}) {
  const ephemeral = generateKeyPair();
  const sharedKey = deriveSharedKey(ephemeral.privateKey, recipientPublicKey, aad);
  const encrypted = encryptAES256GCM(payload, sharedKey, aad);
  return {
    envelope: {
      e2ee: 'v1',
      kid: recipientKeyId,
      epk: ephemeral.publicKey,
      ...encrypted
    },
    ephemeralPrivateKey: ephemeral.privateKey,
    ephemeralPublicKey: ephemeral.publicKey
  };
}

/**
 * Opens an E2EE envelope using the recipient's X25519 private key.
 */
export function openE2EE(envelope, myPrivateKey, { aad = '', parseJson = true } = {}) {
  if (!envelope || envelope.e2ee !== 'v1' || !envelope.epk) {
    throw new ValidationError('Invalid E2EE v1 envelope.');
  }
  const sharedKey = deriveSharedKey(myPrivateKey, envelope.epk, aad);
  const plaintext = decryptAES256GCM(envelope, sharedKey, aad);
  if (!parseJson) return plaintext;
  try {
    return JSON.parse(plaintext);
  } catch {
    return plaintext;
  }
}

/**
 * Field-level database encryption with key rotation support.
 */
export function createFieldEncryptor({ keyId = 'k1', masterKey = crypto.randomBytes(32) } = {}) {
  const keys = new Map();
  let activeKeyId = keyId;
  keys.set(keyId, Buffer.isBuffer(masterKey) ? masterKey : Buffer.from(masterKey, 'base64url'));

  return {
    encryptField(value, contextAad = '') {
      const key = keys.get(activeKeyId);
      const enc = encryptAES256GCM(String(value), key, contextAad);
      return `enc:v1:${activeKeyId}:${enc.iv}:${enc.tag}:${enc.ct}`;
    },

    decryptField(ciphertext, contextAad = '') {
      if (typeof ciphertext !== 'string' || !ciphertext.startsWith('enc:v1:')) {
        return ciphertext;
      }
      const [, , kid, iv, tag, ct] = ciphertext.split(':');
      const key = keys.get(kid);
      if (!key) {
        throw new AuthorizationError(`Unknown encryption key id "${kid}".`, { code: 'UNKNOWN_KEY_ID' });
      }
      return decryptAES256GCM({ iv, tag, ct }, key, contextAad);
    },

    rotateKey(newKeyId, newMasterKey = crypto.randomBytes(32)) {
      keys.set(newKeyId, Buffer.isBuffer(newMasterKey) ? newMasterKey : Buffer.from(newMasterKey, 'base64url'));
      activeKeyId = newKeyId;
      return newKeyId;
    },

    activeKeyId: () => activeKeyId
  };
}

/**
 * Secure password hashing using scrypt with random 16-byte salt & constant-time verification.
 */
export function hashPassword(password) {
  if (!password || typeof password !== 'string') {
    throw new ValidationError('Password must be a non-empty string.');
  }
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64);
  return `scrypt:v1:${salt.toString('base64url')}:${derived.toString('base64url')}`;
}

export function verifyPassword(password, storedHash) {
  if (!password || typeof storedHash !== 'string' || !storedHash.startsWith('scrypt:v1:')) {
    return false;
  }
  const [, , saltB64, hashB64] = storedHash.split(':');
  if (!saltB64 || !hashB64) return false;
  const salt = Buffer.from(saltB64, 'base64url');
  const expected = Buffer.from(hashB64, 'base64url');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/**
 * Ed25519 digital signatures for tamper-evident tokens and signed payloads.
 */
export function generateSigningKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url')
  };
}

export function signEd25519(data, privateKeyB64) {
  const key = crypto.createPrivateKey({
    key: Buffer.from(privateKeyB64, 'base64url'),
    format: 'der',
    type: 'pkcs8'
  });
  const buf = Buffer.from(typeof data === 'string' ? data : JSON.stringify(data), 'utf8');
  return crypto.sign(null, buf, key).toString('base64url');
}

export function verifyEd25519(data, signatureB64, publicKeyB64) {
  try {
    const key = crypto.createPublicKey({
      key: Buffer.from(publicKeyB64, 'base64url'),
      format: 'der',
      type: 'spki'
    });
    const buf = Buffer.from(typeof data === 'string' ? data : JSON.stringify(data), 'utf8');
    return crypto.verify(null, buf, key, Buffer.from(signatureB64, 'base64url'));
  } catch {
    return false;
  }
}

/**
 * One-line End-to-End Encrypted HTTP client for aifusion.js servers with `app.enableE2EE()`.
 * Automatically fetches `/.well-known/aifusion-e2ee`, encrypts the request body with an
 * ephemeral X25519 + AES-256-GCM envelope, and decrypts the server's E2EE response.
 */
export function createE2EEFetch({ serverUrl, serverPublicKey = null, fetchImpl = globalThis.fetch } = {}) {
  const base = String(serverUrl || '').replace(/\/+$/, '');
  let cachedPubKey = serverPublicKey;
  let cachedKeyId = null;

  async function ensureServerKey() {
    if (cachedPubKey) return { publicKey: cachedPubKey, keyId: cachedKeyId };
    const res = await fetchImpl(`${base}/.well-known/aifusion-e2ee`);
    if (!res.ok) throw new Error(`Failed to fetch E2EE public key (HTTP ${res.status})`);
    const info = await res.json();
    cachedPubKey = info.publicKey;
    cachedKeyId = info.keyId;
    return info;
  }

  return async function e2eeFetch(routePath, { method = 'POST', body = {}, headers = {} } = {}) {
    const { publicKey, keyId } = await ensureServerKey();
    const normalizedPath = routePath.startsWith('/') ? routePath : `/${routePath}`;
    const sealed = sealE2EE(body, publicKey, { aad: normalizedPath, recipientKeyId: keyId });

    const res = await fetchImpl(`${base}${normalizedPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Aifusion-E2EE': 'v1',
        ...headers
      },
      body: JSON.stringify(sealed.envelope)
    });

    const json = await res.json();
    if (res.headers.get('x-aifusion-e2ee') === 'v1' && json?.e2ee === 'v1') {
      const decrypted = openE2EE(json, sealed.ephemeralPrivateKey, { aad: normalizedPath });
      return { status: res.status, encrypted: true, data: decrypted, rawEnvelope: json };
    }

    return { status: res.status, encrypted: false, data: json };
  };
}
