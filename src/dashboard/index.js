// Starts the dashboard web server alongside the bot, if it's configured in .env.
const { PermissionFlagsBits } = require('discord.js');
const { createApp } = require('./app');
const { createDiscordOAuth } = require('./discord-oauth');

// The dashboard is optional, like backups: it starts only when these are set.
const NEEDED = ['PUBLIC_URL', 'DISCORD_CLIENT_SECRET', 'SESSION_SECRET'];

function dashboardConfig(env = process.env) {
  const missing = NEEDED.filter((name) => !env[name]);
  if (missing.length) return { enabled: false, missing };
  if (env.SESSION_SECRET.length < 32) {
    throw new Error('SESSION_SECRET must be at least 32 characters. Generate one with: npm run genkey');
  }
  return {
    enabled: true,
    publicUrl: env.PUBLIC_URL.replace(/\/+$/, ''),
    sessionSecret: env.SESSION_SECRET,
    clientId: env.DISCORD_CLIENT_ID,
    clientSecret: env.DISCORD_CLIENT_SECRET,
    port: Number(env.DASHBOARD_PORT || 3000),
  };
}

// Answers "which servers is the bot in?" and "can this person manage that server?"
// using the bot's live Discord connection.
function botFromClient(client) {
  return {
    guilds: () => [...client.guilds.cache.values()].map((g) => ({ id: g.id, name: g.name })),
    async canManage(guildId, userId) {
      const guild = client.guilds.cache.get(guildId);
      if (!guild) return false;
      if (guild.ownerId === userId) return true;
      try {
        const member = await guild.members.fetch(userId);
        return member.permissions.has(PermissionFlagsBits.ManageGuild);
      } catch {
        return false; // not a member any more
      }
    },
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
  const app = createApp({ repo, backups, bot: botFromClient(client), oauth, keys, config });
  const server = app.listen(config.port, () => {
    console.log(`Dashboard listening on port ${config.port}, public address ${config.publicUrl}`);
  });
  return server;
}

module.exports = { startDashboard, dashboardConfig, botFromClient };
