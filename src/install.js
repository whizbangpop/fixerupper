// The "Add to server" (install) link.
//
// In the Developer Portal, under Installation > Install Link, you can choose
// "Custom URL" instead of Discord's own link. We point that at PUBLIC_URL/invite,
// and the bot's web server sends people on to Discord's authorize page with the
// right permissions already filled in. That way the "Add App" button on the bot's
// profile, /about, and the dashboard all use one link that we control.
const { PermissionFlagsBits } = require('discord.js');

// What fixerupper needs in a server, and nothing more:
//   View Channels + Read Message History: see the roleplay channels and their history
//   Send Messages: reply in them
//   Manage Channels: make a category for each world, and add, rename and delete its channels
//   Manage Webhooks: post messages under a character's name and picture
//   Manage Messages: remove the player's original message once it's reposted as their character
//   Attach Files: carry pictures over when reposting
const PERMISSIONS = PermissionFlagsBits.ViewChannel
  | PermissionFlagsBits.SendMessages
  | PermissionFlagsBits.ReadMessageHistory
  | PermissionFlagsBits.ManageChannels
  | PermissionFlagsBits.ManageWebhooks
  | PermissionFlagsBits.ManageMessages
  | PermissionFlagsBits.AttachFiles;

// bot = join the server; applications.commands = slash commands.
const BOT_SCOPES = ['bot', 'applications.commands'];

// Discord IDs ("snowflakes") are long numbers.
const isSnowflake = (value) => typeof value === 'string' && /^\d{17,20}$/.test(value);

/**
 * Builds the Discord authorize link that adds the bot to a server.
 *
 * @param {object} opts
 * @param {string} opts.clientId     the Application ID
 * @param {string} [opts.guildId]    preselect this server in Discord's server picker
 * @param {string} [opts.redirectUri] where Discord sends people afterwards (dashboard only)
 * @param {string} [opts.state]      anti-forgery value checked when they come back
 * @param {string[]} [opts.extraScopes] e.g. identify + guilds, to log them in at the same time
 */
function installUrl({ clientId, guildId, redirectUri, state, extraScopes = [] }) {
  if (!clientId) throw new Error('Missing DISCORD_CLIENT_ID in .env (see .env.example)');
  const params = new URLSearchParams({
    client_id: clientId,
    scope: [...BOT_SCOPES, ...extraScopes].join(' '),
    permissions: PERMISSIONS.toString(),
    integration_type: '0', // 0 = install to a server (not to a user's own account)
  });
  if (isSnowflake(guildId)) params.set('guild_id', guildId);
  // Discord only sends people back to us if we ask for a code as well.
  if (redirectUri) {
    params.set('response_type', 'code');
    params.set('redirect_uri', redirectUri);
    if (state) params.set('state', state);
  }
  return `https://discord.com/oauth2/authorize?${params}`;
}

module.exports = { installUrl, PERMISSIONS, BOT_SCOPES, isSnowflake };
