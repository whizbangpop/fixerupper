const test = require('node:test');
const assert = require('node:assert');
const { openDatabase } = require('../src/db');
const { issueWorldKey, peekKeyDelivery, claimKeyDelivery } = require('../src/keys');
const { decryptBackup, aadFor } = require('../src/backup');
const { sealForPublicKey } = require('../src/crypto');
const { createKeyServer } = require('../src/web/keyServer');

function setup() {
  const repo = openDatabase(':memory:');
  const world = repo.createWorld({ guildId: 'g1', name: 'Eldoria', createdBy: 'u1' });
  const key = issueWorldKey(repo, world.id, 'u1');
  return { repo, world: repo.getWorldById(world.id), key, token: key.url.split('/key/')[1] };
}

test('one-time link: peek does not consume, claim works exactly once', () => {
  const { repo, world, key, token } = setup();
  assert.strictEqual(world.key_id, key.keyId);
  assert.ok(world.public_key);
  assert.ok(!JSON.stringify(repo.raw.prepare('SELECT * FROM key_deliveries').all()).includes(token), 'token not stored');

  const peek = peekKeyDelivery(repo, token);
  assert.deepStrictEqual([peek.worldId, peek.userId], [world.id, 'u1']);
  assert.ok(peek.expiresAt > new Date());
  assert.ok(peekKeyDelivery(repo, token), 'still there after peek');

  const claimed = claimKeyDelivery(repo, token);
  assert.match(claimed.privateKey, /^fxu1_/);
  assert.strictEqual(claimKeyDelivery(repo, token), null, 'second claim fails');
  assert.strictEqual(peekKeyDelivery(repo, token), null);

  // The delivered key opens a backup made with the stored public key.
  const doc = { payload: sealForPublicKey({ ok: true }, world.public_key, aadFor(world.key_id)) };
  assert.deepStrictEqual(decryptBackup(doc, claimed.privateKey), { ok: true });
});

test('expired links and replaced keys stop working', () => {
  const { repo, world, token } = setup();
  repo.raw.prepare("UPDATE key_deliveries SET expires_at = datetime('now', '-1 minute')").run();
  assert.strictEqual(claimKeyDelivery(repo, token), null);

  const second = issueWorldKey(repo, world.id, 'u1');
  const third = issueWorldKey(repo, world.id, 'u1');
  assert.strictEqual(peekKeyDelivery(repo, second.url.split('/key/')[1]), null, 'new key replaces unopened link');
  assert.ok(peekKeyDelivery(repo, third.url.split('/key/')[1]));
});

test('key page: GET shows a button, POST reveals once', async () => {
  const { repo, token } = setup();
  const server = createKeyServer(repo).listen(0);
  const base = `http://127.0.0.1:${server.address().port}/key/${token}`;
  try {
    const get = await fetch(base);
    assert.strictEqual(get.status, 200);
    const html = await get.text();
    assert.match(html, /Reveal my key/);
    assert.doesNotMatch(html, /fxu1_/);
    assert.strictEqual(get.headers.get('cache-control'), 'no-store');

    const post = await fetch(base, { method: 'POST' });
    assert.match(await post.text(), /fxu1_/);
    assert.strictEqual((await fetch(base, { method: 'POST' })).status, 410);
    assert.strictEqual((await fetch(base)).status, 410);
  } finally {
    server.close();
  }
});
