// Encryption helpers. Everything here runs on the bot's machine, so MongoDB only
// ever sees ciphertext.
//
// Backups use public-key ("hybrid") encryption so the bot can LOCK a backup
// without being able to UNLOCK it:
//   - Each world has an X25519 key pair. The bot stores only the public key.
//   - For each backup, a throwaway (ephemeral) key pair is made and combined with
//     the world's public key (Diffie-Hellman) to get a shared secret.
//   - HKDF turns that secret into a one-off AES-256-GCM key, which encrypts the
//     gzipped JSON. AES-GCM also detects tampering.
//   - Only the holder of the world's private key can recompute the secret.
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const BACKUP_ALG = 'x25519-hkdf-sha256-aes-256-gcm';
const BACKUP_VERSION = 2;
const PRIVATE_KEY_PREFIX = 'fxu1_';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (str) => Buffer.from(str, 'base64url');

// ---- Keys ---------------------------------------------------------------

function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  return {
    publicKey: b64u(spki),
    privateKey: PRIVATE_KEY_PREFIX + b64u(privateKey.export({ type: 'pkcs8', format: 'der' })),
    keyId: keyIdOf(b64u(spki)),
  };
}

// A short fingerprint of a public key, stamped on backups so we know which key opens them.
function keyIdOf(publicKey) {
  return crypto.createHash('sha256').update(unb64u(publicKey)).digest('hex').slice(0, 16);
}

function parsePrivateKey(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed.startsWith(PRIVATE_KEY_PREFIX)) throw new Error('That does not look like a fixerupper key (it should start with fxu1_).');
  try {
    const key = crypto.createPrivateKey({ key: unb64u(trimmed.slice(PRIVATE_KEY_PREFIX.length)), format: 'der', type: 'pkcs8' });
    if (key.asymmetricKeyType !== 'x25519') throw new Error();
    return key;
  } catch {
    throw new Error('That key is damaged or incomplete. Check you copied all of it.');
  }
}

function publicKeyFromPrivate(privateKey) {
  return b64u(crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }));
}

// ---- Symmetric (AES-256-GCM) -------------------------------------------

function aesEncrypt(plaintext, key, aad) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv: b64u(iv), tag: b64u(cipher.getAuthTag()), data: b64u(data) };
}

function aesDecrypt({ iv, tag, data }, key, aad) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, unb64u(iv));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(unb64u(tag));
  return Buffer.concat([decipher.update(unb64u(data)), decipher.final()]);
}

const hkdf = (secret, info) => Buffer.from(crypto.hkdfSync('sha256', secret, Buffer.alloc(0), info, 32));

// ---- Backups -------------------------------------------------------------

function sealForPublicKey(data, publicKey, aad) {
  const recipient = crypto.createPublicKey({ key: unb64u(publicKey), format: 'der', type: 'spki' });
  const ephemeral = crypto.generateKeyPairSync('x25519');
  const epk = ephemeral.publicKey.export({ type: 'spki', format: 'der' });
  const shared = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient });
  const key = hkdf(Buffer.concat([shared, epk, unb64u(publicKey)]), 'fixerupper-backup-v2');
  const plaintext = zlib.gzipSync(Buffer.from(JSON.stringify(data), 'utf8'));
  return { v: BACKUP_VERSION, alg: BACKUP_ALG, keyId: keyIdOf(publicKey), epk: b64u(epk), ...aesEncrypt(plaintext, key, aad) };
}

function openWithPrivateKey(envelope, privateKeyText, aad) {
  if (envelope.v !== BACKUP_VERSION || envelope.alg !== BACKUP_ALG) {
    throw new Error(`Unsupported backup format (v=${envelope.v}).`);
  }
  const privateKey = parsePrivateKey(privateKeyText);
  const publicKey = publicKeyFromPrivate(privateKey);
  if (keyIdOf(publicKey) !== envelope.keyId) {
    throw new Error(`That key doesn't match this backup (backup needs key ${envelope.keyId}, you gave ${keyIdOf(publicKey)}).`);
  }
  const epk = unb64u(envelope.epk);
  const shared = crypto.diffieHellman({
    privateKey,
    publicKey: crypto.createPublicKey({ key: epk, format: 'der', type: 'spki' }),
  });
  const key = hkdf(Buffer.concat([shared, epk, unb64u(publicKey)]), 'fixerupper-backup-v2');
  return JSON.parse(zlib.gunzipSync(aesDecrypt(envelope, key, aad)).toString('utf8'));
}

// ---- Secrets sealed with a random token (used by one-time links) ---------

function newToken() {
  return b64u(crypto.randomBytes(32));
}
function tokenLookupHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}
function sealWithToken(secret, token, aad) {
  return JSON.stringify(aesEncrypt(Buffer.from(secret, 'utf8'), hkdf(unb64u(token), 'fixerupper-key-delivery'), aad));
}
function openWithToken(sealed, token, aad) {
  return aesDecrypt(JSON.parse(sealed), hkdf(unb64u(token), 'fixerupper-key-delivery'), aad).toString('utf8');
}

module.exports = {
  generateKeyPair, keyIdOf, parsePrivateKey,
  sealForPublicKey, openWithPrivateKey,
  newToken, tokenLookupHash, sealWithToken, openWithToken,
};
