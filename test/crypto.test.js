const test = require('node:test');
const assert = require('node:assert');
const { generateKeyPair, keyIdOf, parsePrivateKey, sealForPublicKey, openWithPrivateKey, newToken, sealWithToken, openWithToken } = require('../src/crypto');

test('a backup sealed with the public key opens with the private key', () => {
  const pair = generateKeyPair();
  assert.match(pair.privateKey, /^fxu1_/);
  assert.strictEqual(pair.keyId, keyIdOf(pair.publicKey));
  const data = { hello: 'world', list: [1, 2, 3] };
  const env = sealForPublicKey(data, pair.publicKey, 'aad');
  assert.ok(!JSON.stringify(env).includes('hello'));
  assert.strictEqual(env.keyId, pair.keyId);
  assert.deepStrictEqual(openWithPrivateKey(env, pair.privateKey, 'aad'), data);
});

test('wrong key, wrong associated data, or tampering is rejected', () => {
  const pair = generateKeyPair();
  const env = sealForPublicKey({ a: 1 }, pair.publicKey, 'aad');
  assert.throws(() => openWithPrivateKey(env, generateKeyPair().privateKey, 'aad'), /doesn't match/);
  assert.throws(() => openWithPrivateKey(env, pair.privateKey, 'other'));
  const bad = Buffer.from(env.data, 'base64url'); bad[0] ^= 1;
  assert.throws(() => openWithPrivateKey({ ...env, data: bad.toString('base64url') }, pair.privateKey, 'aad'));
});

test('private keys are validated', () => {
  assert.throws(() => parsePrivateKey('hello'), /fxu1_/);
  assert.throws(() => parsePrivateKey('fxu1_abc'), /damaged/);
  assert.ok(parsePrivateKey(`  ${generateKeyPair().privateKey}\n`));
});

test('token sealing round-trips and needs the right token', () => {
  const t = newToken();
  const sealed = sealWithToken('secret', t, 'x');
  assert.ok(!sealed.includes('secret'));
  assert.strictEqual(openWithToken(sealed, t, 'x'), 'secret');
  assert.throws(() => openWithToken(sealed, newToken(), 'x'));
});
