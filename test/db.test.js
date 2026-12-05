const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { openDatabase } = require('../src/db');
const { encryptJson, decryptJson } = require('../src/crypto');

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

  const key = crypto.randomBytes(32);
  const snapshot = decryptJson(encryptJson(repo.exportWorld(world.id), key, 'x'), key, 'x');
  const restored = repo.importWorld(snapshot, { guildId: 'g1', name: 'Eldoria (restored)', restoredBy: 'u2' });
  const out = repo.exportWorld(restored.id);
  assert.strictEqual(out.characters[0].name, 'Mira');
  assert.strictEqual(out.messages[0].content, 'Hello!');
  assert.strictEqual(out.messages[0].character_id, out.characters[0].id);
  assert.strictEqual(repo.getActiveCharacter(restored.id, 'u1').name, 'Mira');
  assert.strictEqual(repo.listWorlds('g1').length, 2, 'original world untouched');
});

test('every slash command builds valid JSON', () => {
  for (const c of require('../src/commands')) assert.ok(c.data.toJSON().name);
});
