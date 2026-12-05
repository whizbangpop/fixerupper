// Character proxying, against a pretend Discord server.
const test = require('node:test');
const assert = require('node:assert');
const { ChannelType } = require('discord.js');
const { openDatabase } = require('../src/db');
const { createWorldInDiscord, addChannel } = require('../src/worldChannels');
const { createProxy, splitContent, isOutOfCharacter, webhookUsername } = require('../src/proxy');
const { fakeGuild, fakeMessage } = require('./helpers/fakeDiscord');

async function setup() {
  const repo = openDatabase(':memory:');
  const guild = fakeGuild();
  const world = repo.createWorld({ guildId: 'g1', name: 'Eldoria', createdBy: 'u1' });
  const { channel: docks } = await createWorldInDiscord(guild, repo, world, 'the docks');
  const market = await addChannel(guild, repo, repo.getWorldById(world.id), 'market');
  const proxy = createProxy({ repo, botUserId: () => 'bot' });
  return { repo, guild, world: repo.getWorldById(world.id), docks, market, proxy };
}

test('a player playing a character is reposted as them, in every channel of the world', async () => {
  const { repo, world, docks, market, proxy } = await setup();
  const mira = repo.createCharacter({ worldId: world.id, ownerId: 'u1', name: 'Mira', avatarUrl: 'https://img.example/m.png' });
  repo.setActiveCharacter(world.id, 'u1', mira.id);

  const m1 = fakeMessage({ channel: docks, content: 'The tide is turning.' });
  assert.strictEqual(await proxy.handleMessage(m1), true);
  assert.ok(m1.deleted, 'original removed');
  assert.deepStrictEqual([docks.sent[0].username, docks.sent[0].avatarURL, docks.sent[0].content],
    ['Mira', 'https://img.example/m.png', 'The tide is turning.']);
  assert.deepStrictEqual(docks.sent[0].allowedMentions, { parse: ['users'] }, 'no @everyone or role pings');

  // Follows them to another channel in the same world, reusing one webhook per channel.
  await proxy.handleMessage(fakeMessage({ channel: market, content: 'Fish!' }));
  await proxy.handleMessage(fakeMessage({ channel: market, content: 'Fresh fish!' }));
  assert.strictEqual(market.sent.length, 2);
  assert.strictEqual(market.webhooks.length, 1);

  const log = repo.exportWorld(world.id).messages;
  assert.deepStrictEqual(log.map((m) => [m.channel_id, m.character_id, m.content]),
    [[docks.id, mira.id, 'The tide is turning.'], [market.id, mira.id, 'Fish!'], [market.id, mira.id, 'Fresh fish!']]);
  assert.strictEqual(log[0].discord_message_id, docks.sent[0].id, 'logs the reposted message');
});

test('left alone: out of character, no character, bots, and channels outside any world', async () => {
  const { repo, guild, world, docks, proxy } = await setup();
  const mira = repo.createCharacter({ worldId: world.id, ownerId: 'u1', name: 'Mira' });
  repo.setActiveCharacter(world.id, 'u1', mira.id);
  const general = await guild.channels.create({ name: 'general', type: ChannelType.GuildText });

  for (const message of [
    fakeMessage({ channel: docks, content: '// brb, dinner' }),
    fakeMessage({ channel: docks, content: '((is this the right channel?))' }),
    fakeMessage({ channel: docks, authorId: 'u2', content: 'I have no character' }),
    fakeMessage({ channel: docks, bot: true, content: 'beep' }),
    fakeMessage({ channel: general, content: 'Not a world channel' }),
  ]) {
    assert.strictEqual(await proxy.handleMessage(message), false, message.content);
    assert.ok(!message.deleted);
  }
  assert.strictEqual(docks.sent.length + general.sent.length, 0);
  assert.strictEqual(repo.countMessages(world.id), 0);
});

test('a character does not follow you into another world', async () => {
  const { repo, guild, world, proxy } = await setup();
  const mira = repo.createCharacter({ worldId: world.id, ownerId: 'u1', name: 'Mira' });
  repo.setActiveCharacter(world.id, 'u1', mira.id);
  const other = repo.createWorld({ guildId: 'g1', name: 'Frostholm', createdBy: 'u1' });
  const { channel: snow } = await createWorldInDiscord(guild, repo, other, 'snow');
  const m = fakeMessage({ channel: snow, content: 'Brr' });
  assert.strictEqual(await proxy.handleMessage(m), false);
  assert.ok(!m.deleted);
});

test('if Discord refuses the repost, the original message stays', async () => {
  const { repo, world, docks, proxy } = await setup();
  repo.setActiveCharacter(world.id, 'u1', repo.createCharacter({ worldId: world.id, ownerId: 'u1', name: 'Mira' }).id);
  docks.createWebhook = async () => { throw new Error('Missing Permissions'); };
  const m = fakeMessage({ channel: docks, content: 'Hello' });
  assert.strictEqual(await proxy.handleMessage(m), false);
  assert.ok(!m.deleted);
});

test('threads: posted into the thread through the parent channel webhook', async () => {
  const { repo, world, docks, proxy } = await setup();
  repo.setActiveCharacter(world.id, 'u1', repo.createCharacter({ worldId: world.id, ownerId: 'u1', name: 'Mira' }).id);
  const thread = { id: 'thread1', parent: docks, isThread: () => true };
  await proxy.handleMessage(fakeMessage({ channel: thread, content: 'Psst' }));
  assert.strictEqual(docks.sent[0].threadId, 'thread1');
  assert.strictEqual(repo.exportWorld(world.id).messages[0].channel_id, docks.id);
});

test('helpers: long messages split, OOC detection, safe webhook names', () => {
  const long = `${'a'.repeat(1500)}\n${'b'.repeat(1500)}`;
  assert.deepStrictEqual(splitContent(long).map((p) => p.length), [1500, 1500]);
  assert.ok(splitContent('x'.repeat(4500)).every((p) => p.length <= 2000));
  assert.ok(isOutOfCharacter('  // hi'));
  assert.ok(!isOutOfCharacter('Hello // there'));
  assert.strictEqual(webhookUsername('Discord Dave'), 'd1scord Dave');
});
