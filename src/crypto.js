// Client-side encryption for backups. Data is encrypted on the bot's machine
// before it is sent to MongoDB, so the database only ever sees ciphertext.
//
// Scheme: JSON -> gzip -> AES-256-GCM.
// - AES-256-GCM both hides the data and detects tampering (the "auth tag").
// - A fresh random 12-byte IV is used for every backup (never reuse an IV with the same key).
// - "Associated data" (aad) binds the ciphertext to its metadata, e.g. the world id,
//   so a backup can't be swapped onto another record without decryption failing.
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const ALGORITHM = 'aes-256-gcm';
const FORMAT_VERSION = 1;

function parseKey(base64Key) {
  const key = Buffer.from(base64Key || '', 'base64');
  if (key.length !== 32) {
    throw new Error('BACKUP_KEY must be 32 bytes encoded as base64. Generate one with: npm run genkey');
  }
  return key;
}

function encryptJson(data, key, aad = '') {
  const plaintext = zlib.gzipSync(Buffer.from(JSON.stringify(data), 'utf8'));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    v: FORMAT_VERSION,
    alg: ALGORITHM,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: ciphertext.toString('base64'),
  };
}

function decryptJson(envelope, key, aad = '') {
  if (envelope.v !== FORMAT_VERSION || envelope.alg !== ALGORITHM) {
    throw new Error(`Unsupported backup format (v=${envelope.v}, alg=${envelope.alg})`);
  }
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
  return JSON.parse(zlib.gunzipSync(plaintext).toString('utf8'));
}

module.exports = { parseKey, encryptJson, decryptJson };
