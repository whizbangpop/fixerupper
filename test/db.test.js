const test = require('node:test');
const assert = require('node:assert');
const { openDatabase } = require('../src/db');
const { generateKeyPair, sealForPublicKey, openWithPrivateKey } = require('../src/crypto');

test('worlds, characters, channels and messages; export + encrypted restore', () => {
  const repo = openDatabase(':memory:');
  const world = repo.createWorld({ guildId: 'g1', name: 'Eldoria', description: 'A misty city', createdBy: 'u1' });
  assert.ok(repo.getWorldByName('g1', 'eldoria'), 'names are case-insensitive');
  assert.throws(() => repo.createWorld({ guildId: 'g1', name: 'ELDORIA', createdBy: 'u1' }));

  repo.setWorldCategory(world.id, 'cat1');
  assert.strictEqual(repo.getWorldByCategory('cat1').id, world.id);
  repo.addWorldChannel(world.id, 'c1', 'the-docks');
  repo.addWorldChannel(world.id, 'c2', 'market');
  repo.renameWorldChannel('c2', 'night-market');

  const mira = repo.createCharacter({ worldId: world.id, ownerId: 'u1', name: 'Mira', avatarUrl: 'https://img.example/m.png' });
  repo.setActiveCharacter(world.id, 'u1', mira.id);
  repo.logMessage({ worldId: world.id, channelId: 'c1', discordMessageId: 'm1', authorId: 'u1', characterId: mira.id, content: 'Hello!' });
  assert.deepStrictEqual(repo.listWorldChannels(world.id).map((c) => [c.name, c.message_count]), [['the-docks', 1], ['night-market', 0]]);
  repo.clearActiveCharacter(world.id, 'u1');
  assert.strictEqual(repo.getActiveCharacter(world.id, 'u1'), undefined);
  repo.setActiveCharacter(world.id, 'u1', mira.id);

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
  assert.strictEqual(out.characters[0].avatar_url, 'https://img.example/m.png');
  assert.deepStrictEqual(repo.channelsToRebuild(snapshot), [{ oldId: 'c1', name: 'the-docks' }, { oldId: 'c2', name: 'night-market' }]);
  repo.moveChannelMessages(restored.id, 'c1', 'new1');
  assert.strictEqual(repo.exportWorld(restored.id).messages[0].channel_id, 'new1');
  assert.strictEqual(repo.exportWorld(world.id).messages[0].channel_id, 'c1', 'original log untouched');
});

test('databases from the sessions era: messages move to their world and channel', () => {
  const os = require('node:os'); const path = require('node:path'); const fs = require('node:fs');
  const Database = require('better-sqlite3');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fxu-')), 'old.db');
  const old = new Database(file);
  old.exec(`
    CREATE TABLE worlds (id INTEGER PRIMARY KEY, guild_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), public_key TEXT, key_id TEXT);
    CREATE TABLE characters (id INTEGER PRIMARY KEY, world_id INTEGER NOT NULL, owner_id TEXT NOT NULL, name TEXT NOT NULL,
      bio TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE sessions (id INTEGER PRIMARY KEY, world_id INTEGER NOT NULL, channel_id TEXT NOT NULL, title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active', started_by TEXT NOT NULL, started_at TEXT NOT NULL DEFAULT (datetime('now')), ended_at TEXT);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL, discord_message_id TEXT, author_id TEXT NOT NULL,
      character_id INTEGER, content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO worlds (id, guild_id, name, created_by) VALUES (1, 'g', 'Old', 'u');
    INSERT INTO sessions (id, world_id, channel_id, title, started_by) VALUES (1, 1, 'chan', 'Arrival', 'u');
    INSERT INTO messages (session_id, author_id, content) VALUES (1, 'u', 'first'), (1, 'u', 'second');
  `);
  old.close();
  const repo = openDatabase(file);
  const log = repo.exportWorld(1).messages;
  assert.deepStrictEqual(log.map((m) => [m.world_id, m.channel_id, m.content]), [[1, 'chan', 'first'], [1, 'chan', 'second']]);
  assert.strictEqual(repo.raw.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sessions'").get(), undefined);
  assert.strictEqual(repo.countMessages(1), 2);
});

test('backups from the sessions era restore their messages and channels', () => {
  const repo = openDatabase(':memory:');
  const snapshot = {
    world: { name: 'Old', description: '' },
    characters: [{ id: 7, owner_id: 'u', name: 'Mira', bio: '', created_at: '2026-01-01 00:00:00' }],
    activeCharacters: [],
    sessions: [{ id: 3, channel_id: 'oldchan', title: 'Arrival' }],
    messages: [{ session_id: 3, author_id: 'u', character_id: 7, content: 'hi', created_at: '2026-01-01 00:00:00' }],
  };
  const world = repo.importWorld(snapshot, { guildId: 'g', name: 'Old', restoredBy: 'u' });
  assert.deepStrictEqual(repo.channelsToRebuild(snapshot), [{ oldId: 'oldchan', name: 'Arrival' }]);
  const [m] = repo.exportWorld(world.id).messages;
  assert.strictEqual(m.channel_id, 'oldchan');
  assert.strictEqual(m.character_id, repo.getCharacterByName(world.id, 'Mira').id);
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
