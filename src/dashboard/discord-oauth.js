// "Log in with Discord" using Discord's OAuth2 flow:
// 1. We send the browser to Discord's authorize page.
// 2. The person approves, and Discord sends them back to /auth/callback with a one-time "code".
// 3. We swap that code for an access token, then use the token once to ask
//    "who is this?" and "which servers are they in?". We don't keep the token.
const { installUrl } = require('../install');

const API = 'https://discord.com/api/v10';

// identify = username and avatar; guilds = the list of servers they're in.
const SCOPES = 'identify guilds';

function createDiscordOAuth({ clientId, clientSecret, redirectUri }) {
  return {
    authorizeUrl(state) {
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: SCOPES,
        state,
        prompt: 'none',
      });
      return `https://discord.com/oauth2/authorize?${params}`;
    },

    // "Add to server" that also logs the person in: Discord adds the bot, then sends
    // them back to /auth/callback with a code (and the server's guild_id), the same as a login.
    installUrl(state, guildId) {
      return installUrl({ clientId, guildId, redirectUri, state, extraScopes: SCOPES.split(' ') });
    },

    async login(code) {
      const tokenRes = await fetch(`${API}/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
      });
      if (!tokenRes.ok) throw new Error(`Discord login failed (${tokenRes.status})`);
      const { access_token: token } = await tokenRes.json();

      const get = async (path) => {
        const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) throw new Error(`Discord API ${path} failed (${res.status})`);
        return res.json();
      };
      const [user, guilds] = await Promise.all([get('/users/@me'), get('/users/@me/guilds')]);
      return {
        user: { id: user.id, username: user.username, globalName: user.global_name ?? null },
        guildIds: guilds.map((g) => g.id),
      };
    },
  };
}

module.exports = { createDiscordOAuth };
