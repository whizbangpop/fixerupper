// Starts the dashboard web server alongside the bot, if it's configured in .env.
const { PermissionFlagsBits } = require('discord.js');
const { createApp } = require('./app');
const { createDiscordOAuth } = require('./discord-oauth');
const worldChannels = require('../worldChannels');

// The dashboard is optional, like backups: it starts only when these are set.
const NEEDED = ['PUBLIC_URL', 'DISCORD_CLIENT_SECRET', 'SESSION_SECRET'];

function dashboardConfig(env = process.env) {
  const missing = NEEDED.filter((name) => !env[name]);
  if (missing.length) return { enabled: false, missing };
  if (env.SESSION_SECRET.length < 32) {
    throw new Error('SESSION_SECRET must be at least 32 characters. Generate one with: npm run secret');
  }
  return {
    enabled: true,
    publicUrl: env.PUBLIC_URL.replace(/\/+$/, ''),
    sessionSecret: env.SESSION_SECRET,
    clientId: env.DISCORD_CLIENT_ID,
    clientSecret: env.DISCORD_CLIENT_SECRET,
    port: Number(env.PORT || 3000),
  };
}

// Answers "which servers is the bot in?" and "can this person manage that server?",
// and makes channel changes, using the bot's live Discord connection.
function botFromClient(client, repo) {
  const guildOf = (guildId) => {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) throw new Error("fixerupper isn't in that server any more.");
    return guild;
  };
  async function hasPermission(guildId, userId, flag) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return false;
    if (guild.ownerId === userId) return true;
    try {
      return (await guild.members.fetch(userId)).permissions.has(flag);
    } catch {
      return false; // not a member any more
    }
  }
  return {
    canManageChannels: (guildId, userId) => hasPermission(guildId, userId, PermissionFlagsBits.ManageChannels),
    addChannel: (world, name) => worldChannels.addChannel(guildOf(world.guild_id), repo, world, name),
    renameChannel: (world, channelId, name) => worldChannels.renameChannel(guildOf(world.guild_id), repo, world, channelId, name),
    deleteChannel: (world, channelId) => worldChannels.deleteChannel(guildOf(world.guild_id), repo, world, channelId),
    // If the bot has left the server, there's nothing to tidy in Discord: just forget the world.
    deleteWorld: (world, opts) => worldChannels.deleteWorld(client.guilds.cache.get(world.guild_id), repo, world, opts),
    restoreWorld: (guildId, snapshot, opts) => worldChannels.restoreWorld(guildOf(guildId), repo, snapshot, opts),
    guilds: () => [...client.guilds.cache.values()].map((g) => ({ id: g.id, name: g.name })),
    canManage: (guildId, userId) => hasPermission(guildId, userId, PermissionFlagsBits.ManageGuild),
  };
}

function startDashboard({ client, repo, backups, keys, env = process.env }) {
  const config = dashboardConfig(env);
  if (!config.enabled) {
    console.warn(`Dashboard disabled: set ${config.missing.join(', ')} in .env to turn it on.`);
    return null;
  }
  const oauth = createDiscordOAuth({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: `${config.publicUrl}/auth/callback`,
  });
  const app = createApp({ repo, backups, bot: botFromClient(client, repo), oauth, keys, config });
  const server = app.listen(config.port, () => {
    console.log(`Dashboard listening on port ${config.port}, public address ${config.publicUrl}`);
  });
  return server;
}

module.exports = { startDashboard, dashboardConfig, botFromClient };
