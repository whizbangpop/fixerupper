// Worlds as Discord categories, and the slash commands that manage them.
const test = require('node:test');
const assert = require('node:assert');
const { ChannelType } = require('discord.js');
const { openDatabase } = require('../src/db');
const wc = require('../src/worldChannels');
const { fakeGuild } = require('./helpers/fakeDiscord');

const perms = (...allowed) => ({ has: (flag) => allowed.includes(flag) });

function fakeInteraction({ guild, channel, sub, options = {}, userId = 'u1', permissions = perms() }) {
  const replies = [];
  return {
    replies, guild, guildId: guild.id, channel, channelId: channel?.id,
    user: { id: userId }, memberPermissions: permissions,
    options: {
      getSubcommand: () => sub,
      getString: (n) => options[n] ?? null,
      getChannel: (n) => options[n] ?? null,
      getInteger: (n) => options[n] ?? null,
      getUser: (n) => options[n] ?? null,
    },
    reply: async (m) => replies.push(m), followUp: async (m) => replies.push(m),
    deferReply: async () => {}, editReply: async (m) => replies.push(m),
  };
}

test('/world create makes a category and its first channel, and needs Manage Channels', async () => {
  const world = require('../src/commands/world');
  const { PermissionFlagsBits } = require('discord.js');
  const repo = openDatabase(':memory:');
  const guild = fakeGuild();

  const denied = fakeInteraction({ guild, sub: 'create', options: { name: 'Eldoria', channel: 'docks' } });
  await world.execute(denied, { repo });
  assert.match(denied.replies[0].content, /Manage Channels/);
  assert.strictEqual(repo.listWorlds('g1').length, 0);

  const i = fakeInteraction({ guild, sub: 'create', options: { name: 'Eldoria', channel: 'The Docks' }, permissions: perms(PermissionFlagsBits.ManageChannels) });
  await world.execute(i, { repo });
  const w = repo.getWorldByName('g1', 'Eldoria');
  const category = guild.channels.cache.get(w.category_id);
  assert.strictEqual(category.type, ChannelType.GuildCategory);
  assert.strictEqual(category.name, 'Eldoria');
  const [first] = repo.listWorldChannels(w.id);
  assert.strictEqual(first.name, 'the-docks');
  assert.strictEqual(guild.channels.cache.get(first.channel_id).parentId, category.id);
  assert.match(i.replies[0], /Created world/);
  assert.match(i.replies[1].content, /one-time|once/i, 'key link sent privately');

  // If Discord refuses, no half-made world is left behind.
  guild.refuse = true;
  const failed = fakeInteraction({ guild, sub: 'create', options: { name: 'Frostholm', channel: 'snow' }, permissions: perms(PermissionFlagsBits.ManageChannels) });
  await world.execute(failed, { repo });
  assert.match(failed.replies[0], /couldn't create/);
  assert.strictEqual(repo.getWorldByName('g1', 'Frostholm'), undefined);
});

test('/channel add, rename, and delete with a confirmation button', async () => {
  const channelCmd = require('../src/commands/channel');
  const repo = openDatabase(':memory:');
  const guild = fakeGuild();
  const w = repo.createWorld({ guildId: 'g1', name: 'Eldoria', createdBy: 'u1' });
  const { channel: docks } = await wc.createWorldInDiscord(guild, repo, w, 'docks');

  // World is worked out from the channel the command is used in.
  const add = fakeInteraction({ guild, channel: docks, sub: 'add', options: { name: 'market' } });
  await channelCmd.execute(add, { repo });
  assert.match(add.replies[0], /Added/);
  const market = repo.listWorldChannels(w.id).find((c) => c.name === 'market');
  assert.ok(market);

  const stranger = fakeInteraction({ guild, channel: docks, sub: 'add', options: { name: 'x' }, userId: 'u2' });
  await channelCmd.execute(stranger, { repo });
  assert.match(stranger.replies[0].content, /creator/);

  const marketChannel = guild.channels.cache.get(market.channel_id);
  const rename = fakeInteraction({ guild, channel: docks, sub: 'rename', options: { name: 'Bazaar', channel: marketChannel } });
  await channelCmd.execute(rename, { repo });
  assert.strictEqual(repo.getWorldChannel(market.channel_id).name, 'bazaar');

  const del = fakeInteraction({ guild, channel: docks, sub: 'delete', options: { channel: marketChannel } });
  await channelCmd.execute(del, { repo });
  const buttons = del.replies[0].components[0].toJSON().components;
  assert.ok(guild.channels.cache.has(market.channel_id), 'nothing deleted before confirming');

  const updates = [];
  const press = (customId) => ({ ...fakeInteraction({ guild, channel: docks }), customId,
    update: async (m) => updates.push(m), editReply: async (m) => updates.push(m), deferUpdate: async () => {} });
  await channelCmd.handleComponent(press(buttons[1].custom_id), { repo });
  assert.ok(guild.channels.cache.has(market.channel_id), 'cancel keeps it');
  await channelCmd.handleComponent(press(buttons[0].custom_id), { repo });
  assert.ok(!guild.channels.cache.has(market.channel_id));
  assert.strictEqual(repo.getWorldChannel(market.channel_id), undefined);
  assert.match(updates.at(-1), /Deleted/);
});

test('channels moved in Discord itself are kept in step', async () => {
  const repo = openDatabase(':memory:');
  const guild = fakeGuild();
  const w = repo.createWorld({ guildId: 'g1', name: 'Eldoria', createdBy: 'u1' });
  const { category } = await wc.createWorldInDiscord(guild, repo, w, 'docks');
  const general = await guild.channels.create({ name: 'general', type: ChannelType.GuildText });

  general.parentId = category.id; // dragged into the world
  wc.syncChannel(repo, general);
  assert.strictEqual(repo.getWorldChannel(general.id).world_id, w.id);
  general.parentId = null; // dragged back out
  wc.syncChannel(repo, general);
  assert.strictEqual(repo.getWorldChannel(general.id), undefined);

  wc.forgetChannel(repo, category); // category deleted
  assert.strictEqual(repo.getWorldById(w.id).category_id, null);
});

test('restore rebuilds the category and channels, and lines the log up with them', async () => {
  const repo = openDatabase(':memory:');
  const guild = fakeGuild();
  const w = repo.createWorld({ guildId: 'g1', name: 'Eldoria', createdBy: 'u1' });
  const { channel: docks } = await wc.createWorldInDiscord(guild, repo, w, 'docks');
  repo.logMessage({ worldId: w.id, channelId: docks.id, authorId: 'u1', content: 'Ahoy' });

  const target = fakeGuild('g2');
  const { world: restored, rebuilt } = await wc.restoreWorld(target, repo, repo.exportWorld(w.id), { name: 'Eldoria', restoredBy: 'u1' });
  assert.ok(rebuilt);
  const [channel] = repo.listWorldChannels(restored.id);
  assert.strictEqual(channel.name, 'docks');
  assert.strictEqual(target.channels.cache.get(channel.channel_id).parentId, restored.category_id);
  assert.strictEqual(repo.exportWorld(restored.id).messages[0].channel_id, channel.channel_id);

  target.refuse = true;
  const partial = await wc.restoreWorld(target, repo, repo.exportWorld(w.id), { name: 'Again', restoredBy: 'u1' });
  assert.strictEqual(partial.rebuilt, false);
  assert.strictEqual(repo.countMessages(partial.world.id), 1, 'story still restored');
});

test('/character use switches character, with suggestions limited to your own', async () => {
  const character = require('../src/commands/character');
  const repo = openDatabase(':memory:');
  const guild = fakeGuild();
  const w = repo.createWorld({ guildId: 'g1', name: 'Eldoria', createdBy: 'u1' });
  const { channel: docks } = await wc.createWorldInDiscord(guild, repo, w, 'docks');
  const mira = repo.createCharacter({ worldId: w.id, ownerId: 'u1', name: 'Mira' });
  const vex = repo.createCharacter({ worldId: w.id, ownerId: 'u1', name: 'Vex' });
  repo.createCharacter({ worldId: w.id, ownerId: 'u2', name: 'Bram' });
  repo.setActiveCharacter(w.id, 'u1', mira.id);

  let suggested;
  await character.autocomplete({
    guildId: 'g1', channel: docks, user: { id: 'u1' },
    options: { getFocused: () => ({ name: 'name', value: '' }), getString: () => null, getSubcommand: () => 'use' },
    respond: async (list) => { suggested = list.map((o) => o.name); },
  }, { repo });
  assert.deepStrictEqual(suggested, ['Mira', 'Vex']);

  const use = fakeInteraction({ guild, channel: docks, sub: 'use', options: { name: 'vex' } });
  await character.execute(use, { repo });
  assert.strictEqual(repo.getActiveCharacter(w.id, 'u1').id, vex.id);

  const theirs = fakeInteraction({ guild, channel: docks, sub: 'use', options: { name: 'Bram' } });
  await character.execute(theirs, { repo });
  assert.match(theirs.replies[0].content, /someone else/);

  await character.execute(fakeInteraction({ guild, channel: docks, sub: 'off' }), { repo });
  assert.strictEqual(repo.getActiveCharacter(w.id, 'u1'), undefined);

  const bad = fakeInteraction({ guild, channel: docks, sub: 'create', options: { name: 'Zed', avatar: 'javascript:alert(1)' } });
  await character.execute(bad, { repo });
  assert.match(bad.replies[0].content, /https/);
  assert.strictEqual(repo.getCharacterByName(w.id, 'Zed'), undefined);
});

test('/world delete: asks first, then removes the world and, unless kept, its category and channels', async () => {
  const worldCmd = require('../src/commands/world');
  const { PermissionFlagsBits } = require('discord.js');
  const repo = openDatabase(':memory:');
  const guild = fakeGuild();
  const keys = require('../src/keys');

  async function makeWorld(name) {
    const w = repo.createWorld({ guildId: 'g1', name, createdBy: 'u1' });
    const { category, channel } = await wc.createWorldInDiscord(guild, repo, w, 'docks');
    await wc.addChannel(guild, repo, repo.getWorldById(w.id), 'market');
    const mira = repo.createCharacter({ worldId: w.id, ownerId: 'u1', name: 'Mira' });
    repo.setActiveCharacter(w.id, 'u1', mira.id);
    repo.logMessage({ worldId: w.id, channelId: channel.id, authorId: 'u1', characterId: mira.id, content: 'Ahoy' });
    keys.issueWorldKey(repo, w.id, 'u1');
    return { w: repo.getWorldById(w.id), category, channel };
  }
  const outside = await guild.channels.create({ name: 'general', type: ChannelType.GuildText });
  const backups = { list: async () => [] };

  // Someone who isn't the creator and lacks Manage Server is refused.
  const { w, category } = await makeWorld('Eldoria');
  const stranger = fakeInteraction({ guild, channel: outside, sub: 'delete', options: { name: 'Eldoria' }, userId: 'u2',
    permissions: perms(PermissionFlagsBits.ManageChannels) });
  await worldCmd.execute(stranger, { repo, backups });
  assert.match(stranger.replies[0].content, /creator, or someone with Manage Server/);

  const ask = fakeInteraction({ guild, channel: outside, sub: 'delete', options: { name: 'Eldoria' } });
  await worldCmd.execute(ask, { repo, backups });
  assert.match(ask.replies[0].content, /no backup/);
  const [all, keep, cancel] = ask.replies[0].components[0].toJSON().components;
  assert.ok(repo.getWorldById(w.id), 'nothing deleted before a button is pressed');

  const updates = [];
  const press = (customId, userId = 'u1') => ({ ...fakeInteraction({ guild, channel: outside, userId }), customId,
    update: async (m) => updates.push(m), editReply: async (m) => updates.push(m) });

  await worldCmd.handleComponent(press(cancel.custom_id), { repo });
  assert.ok(repo.getWorldById(w.id));

  await worldCmd.handleComponent(press(all.custom_id), { repo });
  assert.strictEqual(repo.getWorldById(w.id), undefined);
  assert.strictEqual(guild.channels.cache.has(category.id), false, 'category deleted');
  assert.strictEqual([...guild.channels.cache.values()].filter((c) => c.parentId === category.id).length, 0, 'its channels deleted');
  assert.ok(guild.channels.cache.has(outside.id), 'other channels untouched');
  for (const table of ['characters', 'messages', 'world_channels', 'active_characters', 'key_deliveries']) {
    assert.strictEqual(repo.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, `${table} emptied`);
  }
  assert.match(updates.at(-1), /Deleted \*\*Eldoria\*\* and its 2 channels/);

  // Keeping the channels leaves Discord alone.
  const second = await makeWorld('Frostholm');
  await worldCmd.handleComponent(press(keep.custom_id.replace(/\d+$/, String(second.w.id))), { repo });
  assert.strictEqual(repo.getWorldById(second.w.id), undefined);
  assert.ok(guild.channels.cache.has(second.category.id));
  assert.ok(guild.channels.cache.has(second.channel.id));

  // If Discord refuses, the world stays in fixerupper.
  const third = await makeWorld('Ashfall');
  third.channel.delete = async () => { throw new Error('Missing Permissions'); };
  await worldCmd.handleComponent(press(all.custom_id.replace(/\d+$/, String(third.w.id))), { repo });
  assert.ok(repo.getWorldById(third.w.id));
  assert.match(updates.at(-1), /Nothing was removed/);
});
