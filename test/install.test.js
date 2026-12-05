// The "Add to server" link: what we ask Discord for, and the /invite redirect.
const test = require('node:test');
const assert = require('node:assert');
const { installUrl, PERMISSIONS } = require('../src/install');
const { createDiscordOAuth } = require('../src/dashboard/discord-oauth');
const { createKeyServer } = require('../src/web/keyServer');

test('install link asks for the bot, slash commands and only the permissions we need', () => {
  const url = new URL(installUrl({ clientId: '111' }));
  assert.strictEqual(url.origin + url.pathname, 'https://discord.com/oauth2/authorize');
  const p = url.searchParams;
  assert.strictEqual(p.get('client_id'), '111');
  assert.strictEqual(p.get('scope'), 'bot applications.commands');
  // View Channels (1024) + Send Messages (2048) + Read Message History (65536) + Manage Channels (16)
  // + Manage Webhooks (536870912) + Manage Messages (8192) + Attach Files (32768)
  assert.strictEqual(p.get('permissions'), '536980496');
  assert.strictEqual(PERMISSIONS, 536980496n);
  assert.strictEqual(p.get('integration_type'), '0');
  assert.strictEqual(p.get('redirect_uri'), null, 'plain link needs no redirect');
  assert.strictEqual(p.get('response_type'), null);
});

test('install link: preselects a server only when given a real server ID', () => {
  assert.strictEqual(new URL(installUrl({ clientId: '1', guildId: '123456789012345678' })).searchParams.get('guild_id'), '123456789012345678');
  assert.strictEqual(new URL(installUrl({ clientId: '1', guildId: 'evil&x=1' })).searchParams.get('guild_id'), null);
  assert.throws(() => installUrl({}), /DISCORD_CLIENT_ID/);
});

test('dashboard install link also logs in and comes back to /auth/callback', () => {
  const oauth = createDiscordOAuth({ clientId: '111', clientSecret: 's', redirectUri: 'https://fx.example/auth/callback' });
  const p = new URL(oauth.installUrl('st4te')).searchParams;
  assert.strictEqual(p.get('scope'), 'bot applications.commands identify guilds');
  assert.strictEqual(p.get('response_type'), 'code');
  assert.strictEqual(p.get('redirect_uri'), 'https://fx.example/auth/callback');
  assert.strictEqual(p.get('state'), 'st4te');
});

test('key server (dashboard off) redirects /invite to Discord', async () => {
  const server = createKeyServer({}, { clientId: '111' }).listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/invite?guild=123456789012345678`, { redirect: 'manual' });
    assert.strictEqual(res.status, 302);
    const p = new URL(res.headers.get('location')).searchParams;
    assert.strictEqual(p.get('client_id'), '111');
    assert.strictEqual(p.get('guild_id'), '123456789012345678');
    assert.strictEqual((await fetch(`${base}/nope`)).status, 404);
  } finally { server.close(); }
});
