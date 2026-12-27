const crypto = require('node:crypto');

const SALT_BYTES = 16;
const KEYLEN = 64;

/**
 * Hash a password with a per-password random salt using scrypt.
 * Format: `<saltHex>:<derivedKeyHex>`.
 */
const hashPassword = (password) => {
  const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, KEYLEN);
  return `${salt}:${derived.toString('hex')}`;
};

/**
 * Verify a password against a stored hash.
 * Supports the legacy unsalted SHA-256 format so existing accounts can log in
 * and be transparently re-hashed to scrypt on their next successful login.
 */
const verifyPassword = (password, storedHash) => {
  if (!storedHash) return { valid: false, needsRehash: false };

  // Legacy SHA-256 (unsalted) hash migration path.
  if (!storedHash.includes(':')) {
    const legacy = crypto.createHash('sha256').update(String(password)).digest('hex');
    if (legacy === storedHash) {
      return { valid: true, needsRehash: true };
    }
    return { valid: false, needsRehash: false };
  }

  // scrypt salted hash: salt:hexDigest
  const [salt, hash] = storedHash.split(':');
  if (!salt || !hash) return { valid: false, needsRehash: false };

  try {
    const derived = crypto.scryptSync(String(password), salt, KEYLEN);
    const provided = Buffer.from(hash, 'hex');
    if (provided.length !== derived.length) {
      return { valid: false, needsRehash: false };
    }
    const valid = crypto.timingSafeEqual(provided, derived);
    return { valid, needsRehash: false };
  } catch (_e) {
    return { valid: false, needsRehash: false };
  }
};

const createToken = (username) => crypto
  .createHash('sha256')
  .update(`${Date.now()}-${username}-${crypto.randomBytes(16).toString('hex')}`)
  .digest('hex');

module.exports = { hashPassword, verifyPassword, createToken };
