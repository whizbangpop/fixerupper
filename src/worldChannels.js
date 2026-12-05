// The Discord side of worlds: every world is a category, and the text channels in
// that category belong to the world. Used by the slash commands and the dashboard.
//
// Each function takes a discord.js Guild (server), so the tests can pass a fake one.
const { ChannelType, PermissionFlagsBits } = require('discord.js');

const TEXT_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement]);

// Who may delete a whole world: its creator, or anyone with Manage Server.
function canDeleteWorld(world, userId, memberPermissions) {
  return world.created_by === userId || Boolean(memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}

// Who may add, rename or delete a world's channels: its creator, or anyone with Manage Channels.
function canManageWorld(world, userId, memberPermissions) {
  return world.created_by === userId || Boolean(memberPermissions?.has(PermissionFlagsBits.ManageChannels));
}

// Discord turns text channel names into lower-case-with-dashes itself; this just checks length.
function cleanChannelName(value) {
  const name = String(value ?? '').trim();
  if (!name || name.length > 100) throw new Error('Channel names must be 1 to 100 characters.');
  return name;
}

// The world a message's channel belongs to. Threads count as part of their parent channel.
function worldForChannel(repo, channel) {
  if (!channel) return undefined;
  const parent = channel.isThread?.() ? channel.parent : channel;
  return repo.getWorldByCategory(parent?.parentId);
}

async function createWorldInDiscord(guild, repo, world, firstChannelName) {
  const category = await guild.channels.create({
    name: world.name, type: ChannelType.GuildCategory, reason: `fixerupper world "${world.name}"`,
  });
  repo.setWorldCategory(world.id, category.id);
  const channel = await addChannel(guild, repo, { ...world, category_id: category.id }, firstChannelName);
  return { category, channel };
}

async function addChannel(guild, repo, world, name) {
  if (!world.category_id) throw new Error(`**${world.name}** has no category in Discord any more.`);
  const channel = await guild.channels.create({
    name: cleanChannelName(name), type: ChannelType.GuildText, parent: world.category_id, reason: `fixerupper world "${world.name}"`,
  });
  repo.addWorldChannel(world.id, channel.id, channel.name);
  return channel;
}

// Finds one of a world's channels in Discord, tidying up the list if it's gone.
async function fetchWorldChannel(guild, repo, world, channelId) {
  const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
  if (!channel) {
    repo.removeWorldChannel(channelId);
    throw new Error('That channel no longer exists.');
  }
  if (channel.parentId !== world.category_id) throw new Error(`That channel isn't part of **${world.name}**.`);
  return channel;
}

async function renameChannel(guild, repo, world, channelId, name) {
  const channel = await fetchWorldChannel(guild, repo, world, channelId);
  const renamed = await channel.setName(cleanChannelName(name), 'Renamed with fixerupper');
  repo.renameWorldChannel(channel.id, renamed.name);
  return renamed;
}

// Deletes the Discord channel. The world's saved log keeps its messages.
async function deleteChannel(guild, repo, world, channelId) {
  const channel = await fetchWorldChannel(guild, repo, world, channelId);
  await channel.delete('Deleted with fixerupper');
  repo.removeWorldChannel(channel.id);
  return channel;
}

// After a restore: a new category and channels with the old names. Old messages are
// pointed at the new channels so the log still lines up.
async function rebuildWorld(guild, repo, world, channels) {
  const category = await guild.channels.create({
    name: world.name, type: ChannelType.GuildCategory, reason: `fixerupper restored world "${world.name}"`,
  });
  repo.setWorldCategory(world.id, category.id);
  const withCategory = { ...world, category_id: category.id };
  const list = channels.length ? channels : [{ oldId: null, name: 'roleplay' }];
  for (const c of list) {
    const channel = await addChannel(guild, repo, withCategory, c.name);
    if (c.oldId) repo.moveChannelMessages(world.id, c.oldId, channel.id);
  }
  return category;
}

// Restores a backup as a new world in this server, with a fresh category and channels.
// Returns { world, rebuilt } where rebuilt is false if Discord refused (e.g. no Manage Channels):
// the world and its log are still restored, just without channels.
async function restoreWorld(guild, repo, snapshot, { name, restoredBy }) {
  const world = repo.importWorld(snapshot, { guildId: guild.id, name, restoredBy });
  try {
    await rebuildWorld(guild, repo, world, repo.channelsToRebuild(snapshot));
    return { world: repo.getWorldById(world.id), rebuilt: true };
  } catch (err) {
    console.error('Restore: could not rebuild channels:', err);
    return { world, rebuilt: false };
  }
}

// Deletes a world. With keepChannels, its category and channels stay in Discord as
// ordinary channels; otherwise they're deleted first. If Discord refuses partway,
// nothing is removed from fixerupper, so it can be tried again.
// Backups are kept: they can still be restored with the world's key.
async function deleteWorld(guild, repo, world, { keepChannels = false } = {}) {
  let deleted = 0;
  if (!keepChannels && world.category_id && guild) {
    const inside = [...guild.channels.cache.values()].filter((c) => c.parentId === world.category_id);
    for (const channel of inside) {
      await channel.delete(`fixerupper world "${world.name}" deleted`);
      deleted += 1;
    }
    const category = guild.channels.cache.get(world.category_id);
    if (category) await category.delete(`fixerupper world "${world.name}" deleted`);
  }
  repo.deleteWorld(world.id);
  return { deletedChannels: deleted };
}

// Keeps the saved channel list in step when people change channels in Discord itself.
function syncChannel(repo, channel) {
  if (channel.type === ChannelType.GuildCategory) return;
  const world = TEXT_TYPES.has(channel.type) ? repo.getWorldByCategory(channel.parentId) : undefined;
  if (world) repo.addWorldChannel(world.id, channel.id, channel.name);
  else if (repo.getWorldChannel(channel.id)) repo.removeWorldChannel(channel.id); // moved out of the world
}

function forgetChannel(repo, channel) {
  if (channel.type === ChannelType.GuildCategory) {
    const world = repo.getWorldByCategory(channel.id);
    if (world) repo.setWorldCategory(world.id, null);
    return;
  }
  repo.removeWorldChannel(channel.id);
}

module.exports = {
  canManageWorld, canDeleteWorld, deleteWorld, cleanChannelName, worldForChannel,
  createWorldInDiscord, addChannel, renameChannel, deleteChannel, rebuildWorld, restoreWorld,
  syncChannel, forgetChannel,
};
