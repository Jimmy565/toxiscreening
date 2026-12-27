const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { hashPassword, verifyPassword, createToken } = require('../lib/security');

test('hashPassword produces a unique salted scrypt hash', () => {
  const first = hashPassword('secret123');
  const second = hashPassword('secret123');

  assert.notEqual(first, second, 'each hash should use a fresh random salt');
  assert.match(first, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
});

test('verifyPassword accepts the correct password and rejects wrong ones', () => {
  const hash = hashPassword('correct horse');

  assert.deepEqual(verifyPassword('correct horse', hash), { valid: true, needsRehash: false });
  assert.deepEqual(verifyPassword('wrong horse', hash), { valid: false, needsRehash: false });
});

test('verifyPassword accepts legacy SHA-256 hashes and flags them for rehashing', () => {
  const legacy = crypto.createHash('sha256').update('legacy-pass').digest('hex');

  assert.deepEqual(verifyPassword('legacy-pass', legacy), { valid: true, needsRehash: true });
  assert.deepEqual(verifyPassword('nope', legacy), { valid: false, needsRehash: false });
});

test('verifyPassword rejects empty and malformed hashes safely', () => {
  assert.deepEqual(verifyPassword('x', null), { valid: false, needsRehash: false });
  assert.deepEqual(verifyPassword('x', ''), { valid: false, needsRehash: false });
  assert.deepEqual(verifyPassword('x', 'not-a-hash'), { valid: false, needsRehash: false });
  assert.deepEqual(verifyPassword('x', 'salt:zznothex'), { valid: false, needsRehash: false });
  assert.deepEqual(verifyPassword('x', 'salt:abcd'), { valid: false, needsRehash: false });
});

test('createToken returns unique 64-character hex tokens', () => {
  const first = createToken('alice');
  const second = createToken('alice');

  assert.notEqual(first, second);
  assert.match(first, /^[0-9a-f]{64}$/);
});
