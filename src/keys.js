// Per-world encryption keys and their one-time delivery links.
//
// When a world is created the bot makes a key pair, keeps the PUBLIC key (to lock
// backups) and hands the PRIVATE key to the world's creator exactly once, through
// a link that stops working after it is opened or after 24 hours. The bot never
// stores the private key in readable form: the pending copy is encrypted with a
// key derived from the link's token, and only a hash of the token is saved. So
// someone with a copy of the database alone can't recover any keys.
//
// Shared by the bot and the web dashboard.
const { generateKeyPair, newToken, tokenLookupHash, sealWithToken, openWithToken } = require('./crypto');

const DELIVERY_TTL_HOURS = 24;
const aadFor = (worldId, userId) => `fixerupper-key-delivery:${worldId}:${userId}`;

function publicUrl() {
  return (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');
}

// Makes a new key pair for a world, saves the public half, and returns a one-time link.
function issueWorldKey(repo, worldId, userId) {
  const pair = generateKeyPair();
  repo.setWorldKey(worldId, pair.publicKey, pair.keyId);
  const token = createKeyDelivery(repo, worldId, userId, pair.privateKey);
  return { keyId: pair.keyId, url: `${publicUrl()}/key/${token}`, expiresInHours: DELIVERY_TTL_HOURS };
}

function createKeyDelivery(repo, worldId, userId, privateKey) {
  const db = repo.raw;
  db.prepare("DELETE FROM key_deliveries WHERE expires_at <= datetime('now')").run();
  // A new key replaces any unopened link for the same world.
  db.prepare('DELETE FROM key_deliveries WHERE world_id = ?').run(worldId);
  const token = newToken();
  db.prepare(
    `INSERT INTO key_deliveries (token_hash, world_id, user_id, sealed, expires_at)
     VALUES (?, ?, ?, ?, datetime('now', ?))`,
  ).run(tokenLookupHash(token), worldId, userId, sealWithToken(privateKey, token, aadFor(worldId, userId)), `+${DELIVERY_TTL_HOURS} hours`);
  return token;
}

// Checks a link without using it up. Returns { worldId, userId, expiresAt } or null.
function peekKeyDelivery(repo, token) {
  const row = repo.raw
    .prepare("SELECT world_id, user_id, expires_at FROM key_deliveries WHERE token_hash = ? AND expires_at > datetime('now')")
    .get(tokenLookupHash(token));
  return row ? { worldId: row.world_id, userId: row.user_id, expiresAt: new Date(row.expires_at.replace(' ', 'T') + 'Z') } : null;
}

// Opens a link: returns { worldId, userId, privateKey } once, then deletes it. Null if invalid/used/expired.
function claimKeyDelivery(repo, token) {
  const db = repo.raw;
  const hash = tokenLookupHash(token);
  return db.transaction(() => {
    const row = db
      .prepare("SELECT * FROM key_deliveries WHERE token_hash = ? AND expires_at > datetime('now')")
      .get(hash);
    if (!row) return null;
    db.prepare('DELETE FROM key_deliveries WHERE token_hash = ?').run(hash);
    return { worldId: row.world_id, userId: row.user_id, privateKey: openWithToken(row.sealed, token, aadFor(row.world_id, row.user_id)) };
  })();
}

module.exports = { issueWorldKey, createKeyDelivery, peekKeyDelivery, claimKeyDelivery, publicUrl, DELIVERY_TTL_HOURS };
