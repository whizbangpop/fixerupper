const test = require('node:test');
const assert = require('node:assert');
const { openDatabase } = require('../src/db');
const { generateKeyPair, sealForPublicKey, openWithPrivateKey } = require('../src/crypto');

test('worlds, characters, sessions and messages; export + encrypted restore', () => {
  const repo = openDatabase(':memory:');
  const world = repo.createWorld({ guildId: 'g1', name: 'Eldoria', description: 'A misty city', createdBy: 'u1' });
  assert.ok(repo.getWorldByName('g1', 'eldoria'), 'names are case-insensitive');
  assert.throws(() => repo.createWorld({ guildId: 'g1', name: 'ELDORIA', createdBy: 'u1' }));

  const mira = repo.createCharacter({ worldId: world.id, ownerId: 'u1', name: 'Mira' });
  repo.setActiveCharacter(world.id, 'u1', mira.id);
  const session = repo.startSession({ worldId: world.id, channelId: 'c1', title: 'Arrival', startedBy: 'u1' });
  assert.throws(() => repo.startSession({ worldId: world.id, channelId: 'c1', title: 'Dup', startedBy: 'u1' }),
    'only one active session per channel');
  repo.logMessage({ sessionId: session.id, discordMessageId: 'm1', authorId: 'u1', characterId: mira.id, content: 'Hello!' });
  repo.endSession(session.id);
  assert.strictEqual(repo.getActiveSession('c1'), undefined);

  const pair = generateKeyPair();
  repo.setWorldKey(world.id, pair.publicKey, pair.keyId);
  const snapshot = openWithPrivateKey(sealForPublicKey(repo.exportWorld(world.id), pair.publicKey, 'x'), pair.privateKey, 'x');
  const restored = repo.importWorld(snapshot, { guildId: 'g1', name: 'Eldoria (restored)', restoredBy: 'u2' });
  assert.strictEqual(repo.getWorldById(restored.id).key_id, pair.keyId, 'restored world keeps its key');
  const out = repo.exportWorld(restored.id);
  assert.strictEqual(out.characters[0].name, 'Mira');
  assert.strictEqual(out.messages[0].content, 'Hello!');
  assert.strictEqual(out.messages[0].character_id, out.characters[0].id);
  assert.strictEqual(repo.getActiveCharacter(restored.id, 'u1').name, 'Mira');
  assert.strictEqual(repo.listWorlds('g1').length, 2, 'original world untouched');
});

test('older databases get the new key columns', () => {
  const os = require('node:os'); const path = require('node:path'); const fs = require('node:fs');
  const Database = require('better-sqlite3');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fxu-')), 'old.db');
  const old = new Database(file);
  old.exec("CREATE TABLE worlds (id INTEGER PRIMARY KEY, guild_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))");
  old.close();
  const repo = openDatabase(file);
  const w = repo.createWorld({ guildId: 'g', name: 'W', createdBy: 'u' });
  repo.setWorldKey(w.id, 'pk', 'kid');
  assert.strictEqual(repo.getWorldById(w.id).key_id, 'kid');
});

test('every slash command builds valid JSON', () => {
  for (const c of require('../src/commands')) assert.ok(c.data.toJSON().name);
});
