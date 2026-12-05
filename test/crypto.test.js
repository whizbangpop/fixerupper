const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { parseKey, encryptJson, decryptJson } = require('../src/crypto');

const key = crypto.randomBytes(32);

test('round-trips data', () => {
  const data = { hello: 'world', list: [1, 2, 3] };
  const env = encryptJson(data, key, 'guild:1');
  assert.ok(!env.data.includes('hello'));
  assert.deepStrictEqual(decryptJson(env, key, 'guild:1'), data);
});

test('rejects the wrong key, tampering, or wrong associated data', () => {
  const env = encryptJson({ a: 1 }, key, 'guild:1');
  assert.throws(() => decryptJson(env, crypto.randomBytes(32), 'guild:1'));
  assert.throws(() => decryptJson(env, key, 'guild:2'));
  const bad = Buffer.from(env.data, 'base64'); bad[0] ^= 1;
  assert.throws(() => decryptJson({ ...env, data: bad.toString('base64') }, key, 'guild:1'));
});

test('parseKey insists on 32 bytes', () => {
  assert.throws(() => parseKey('short'));
  assert.strictEqual(parseKey(key.toString('base64')).length, 32);
});
