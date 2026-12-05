// Importing a roleplay that was already written in a channel, and handing characters over.
const test = require('node:test');
const assert = require('node:assert');
const { openDatabase } = require('../src/db');
const { toImportRecord, fetchHistory, parseMessageId } = require('../src/importer');

// Just enough of a discord.js Message for the importer.
let nextId = 100000000000000000n;
function msg({ username, userId = 'u-' + username, webhookId = null, applicationId = null, bot = false, content = 'hi', system = false }) {
  nextId += 1n;
  return {
    id: String(nextId), webhookId, applicationId, system, content,
    author: { id: webhookId ?? userId, username, bot: bot || Boolean(webhookId) },
    attachments: new Map(),
    createdAt: new Date(Date.UTC(2026, 0, 1) + Number(nextId % 100000n) * 1000),
  };
}

test('characters come from the name on each webhook message, not the webhook', () => {
  // One Tupperbox-style webhook ("Tupperhook") posting as two characters.
  const a = toImportRecord(msg({ username: 'Mira', webhookId: 'w1', content: 'The fog rolls in.' }));
  const b = toImportRecord(msg({ username: 'Bram', webhookId: 'w1' }));
  assert.strictEqual(a.characterName, 'Mira');
  assert.strictEqual(b.characterName, 'Bram');
  assert.strictEqual(a.content, 'The fog rolls in.');
  assert.match(a.createdAt, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);

  const person = toImportRecord(msg({ username: 'skye', content: '(brb)' }));
  assert.strictEqual(person.characterName, null, 'people are kept, untagged');
  assert.strictEqual(person.authorId, 'u-skye');

  assert.strictEqual(toImportRecord(msg({ username: 'fixerupper', bot: true })), null, 'bots skipped');
  assert.strictEqual(toImportRecord(msg({ username: 'fixerupper', webhookId: 'app', applicationId: 'app' })), null,
    'slash-command replies skipped');
  assert.strictEqual(toImportRecord(msg({ username: 'x', system: true })), null, 'system messages skipped');
  assert.strictEqual(toImportRecord(msg({ username: 'Mira', webhookId: 'w1', content: '' })), null, 'empty skipped');
});

test('importing creates characters for the importer, skips duplicates, and reuses existing ones', () => {
  const repo = openDatabase(':memory:');
  const world = repo.createWorld({ guildId: 'g1', name: 'Eldoria', createdBy: 'u1' });
  const bram = repo.createCharacter({ worldId: world.id, ownerId: 'u2', name: 'Bram' });
  const messages = [
    msg({ username: 'Mira', webhookId: 'w1', content: 'one' }),
    msg({ username: 'bram', webhookId: 'w1', content: 'two' }),
    msg({ username: 'skye', content: 'ooc' }),
    msg({ username: 'Mira', webhookId: 'w1', content: 'three' }),
  ].map(toImportRecord);

  const r = repo.importSession({ worldId: world.id, channelId: 'c1', title: 'Old times', importedBy: 'u1', messages });
  assert.strictEqual(r.imported, 4);
  assert.deepStrictEqual(r.created.map((c) => c.name), ['Mira']);
  assert.deepStrictEqual(r.existing.map((c) => c.id), [bram.id], 'matched case-insensitively');
  assert.strictEqual(r.session.status, 'ended');
  assert.strictEqual(repo.getActiveSession('c1'), undefined, 'channel stays free for a live session');

  const mira = repo.getCharacterByName(world.id, 'Mira');
  assert.strictEqual(mira.owner_id, 'u1');
  assert.strictEqual(mira.needs_owner, 1);
  assert.strictEqual(repo.getCharacterById(bram.id).owner_id, 'u2', 'existing owner untouched');
  assert.strictEqual(repo.getActiveCharacter(world.id, 'u1'), undefined, 'importer is not made to play them');

  const log = repo.exportWorld(world.id).messages;
  assert.deepStrictEqual(log.map((m) => m.character_id), [mira.id, bram.id, null, mira.id]);

  const again = repo.importSession({ worldId: world.id, channelId: 'c1', title: 'Again', importedBy: 'u1', messages });
  assert.strictEqual(again.session, null);
  assert.strictEqual(again.duplicates, 4);
});

test('handing a character over', () => {
  const repo = openDatabase(':memory:');
  const world = repo.createWorld({ guildId: 'g1', name: 'Eldoria', createdBy: 'u1' });
  const { created } = repo.importSession({
    worldId: world.id, channelId: 'c1', title: 'T', importedBy: 'u1',
    messages: [msg({ username: 'Mira', webhookId: 'w' }), msg({ username: 'Bram', webhookId: 'w' })].map(toImportRecord),
  });
  assert.strictEqual(repo.listCharactersNeedingOwner(world.id, 'u1').length, 2);
  const [bram, mira] = created.sort((a, b) => a.name.localeCompare(b.name));
  repo.setActiveCharacter(world.id, 'u1', mira.id); // the importer had been playing Mira

  const moved = repo.reassignCharacter(mira.id, 'u2');
  assert.strictEqual(moved.owner_id, 'u2');
  assert.strictEqual(moved.needs_owner, 0);
  assert.strictEqual(repo.getActiveCharacter(world.id, 'u1'), undefined, 'old holder stops playing it');
  assert.strictEqual(repo.getActiveCharacter(world.id, 'u2').id, mira.id, "new owner's first character becomes active");
  assert.deepStrictEqual(repo.listCharactersNeedingOwner(world.id, 'u1').map((c) => c.id), [bram.id]);

  // Survives a backup and restore.
  const restored = repo.importWorld(repo.exportWorld(world.id), { guildId: 'g1', name: 'Copy', restoredBy: 'u1' });
  assert.strictEqual(repo.getCharacterByName(restored.id, 'Bram').needs_owner, 1);
});

test('reading channel history oldest first, with a start message and a limit', async () => {
  const all = Array.from({ length: 250 }, (_, i) => msg({ username: 'p', content: String(i) })); // oldest first
  const channel = {
    messages: {
      async fetch({ limit, before }) {
        const newestFirst = [...all].reverse().filter((m) => !before || BigInt(m.id) < BigInt(before)).slice(0, limit);
        const page = new Map(newestFirst.map((m) => [m.id, m]));
        page.last = () => newestFirst[newestFirst.length - 1];
        return page;
      },
    },
  };
  const whole = await fetchHistory(channel);
  assert.strictEqual(whole.messages.length, 250);
  assert.strictEqual(whole.messages[0].content, '0');
  assert.strictEqual(whole.truncated, false);

  const fromLink = `https://discord.com/channels/1/2/${all[200].id}`;
  const part = await fetchHistory(channel, { fromId: parseMessageId(fromLink) });
  assert.deepStrictEqual([part.messages.length, part.messages[0].content], [50, '200']);

  const capped = await fetchHistory(channel, { max: 120 });
  assert.deepStrictEqual([capped.messages.length, capped.messages[0].content, capped.truncated], [120, '130', true]);
  assert.strictEqual(parseMessageId('nope'), null);
});

test('the "who plays these?" menus hand characters over', async () => {
  const character = require('../src/commands/character');
  const repo = openDatabase(':memory:');
  const world = repo.createWorld({ guildId: 'g1', name: 'Eldoria', createdBy: 'u1' });
  repo.importSession({ worldId: world.id, channelId: 'c1', title: 'T', importedBy: 'u1',
    messages: [msg({ username: 'Mira', webhookId: 'w' })].map(toImportRecord) });
  const prompt = character.assignPrompt(repo, world, 'u1');
  const menu = prompt.components[0].toJSON().components[0];
  assert.strictEqual(menu.options[0].label, 'Mira');

  let shown;
  const base = { user: { id: 'u1' }, memberPermissions: { has: () => false }, update: async (p) => { shown = p; } };
  await character.handleComponent({ ...base, customId: menu.custom_id, values: [menu.options[0].value] }, { repo });
  const userMenu = shown.components[0].toJSON().components[0];
  assert.match(shown.content, /Who plays \*\*Mira\*\*/);

  // Someone else can't hand it over.
  await character.handleComponent({ ...base, user: { id: 'u3' }, customId: userMenu.custom_id,
    users: new Map([['u3', { id: 'u3', bot: false }]]) }, { repo });
  assert.strictEqual(repo.getCharacterByName(world.id, 'Mira').owner_id, 'u1');

  const users = new Map([['u2', { id: 'u2', bot: false }]]);
  users.first = () => users.get('u2');
  await character.handleComponent({ ...base, customId: userMenu.custom_id, users }, { repo });
  assert.strictEqual(repo.getCharacterByName(world.id, 'Mira').owner_id, 'u2');
  assert.match(shown.content, /now belongs to <@u2>/);
  assert.deepStrictEqual(shown.components, [], 'nothing left to hand over');
});
