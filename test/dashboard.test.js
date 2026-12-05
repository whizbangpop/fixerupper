// Drives the dashboard over real HTTP with a fake Discord, fake backups and fake key links.
const test = require('node:test');
const assert = require('node:assert');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/dashboard/app');
const keys = require('../src/keys');
const { decryptBackup, aadFor } = require('../src/backup');
const { sealForPublicKey } = require('../src/crypto');
const worldChannels = require('../src/worldChannels');
const { fakeGuild } = require('./helpers/fakeDiscord');

function setup({ userId = 'u1' } = {}) {
  const repo = openDatabase(':memory:');
  const world = repo.createWorld({ guildId: 'g1', name: 'Eldoria', description: 'Misty <b>port</b>', createdBy: 'u1' });
  repo.createWorld({ guildId: 'g3', name: 'Secret', createdBy: 'u9' }); // a server u1 isn't in
  // The creator's one-time key link, made the same way /world create does.
  const token = new URL(keys.issueWorldKey(repo, world.id, 'u1').url).pathname.split('/key/')[1];
  const theirs = repo.createCharacter({ worldId: world.id, ownerId: 'u2', name: 'Bram' });

  // Fake Discord servers, driven through the real world/channel code.
  const guilds = { g1: fakeGuild('g1'), g2: fakeGuild('g2'), g3: fakeGuild('g3') };
  const bot = {
    guilds: () => [{ id: 'g1', name: 'Tavern' }, { id: 'g2', name: 'New Home' }, { id: 'g3', name: 'Elsewhere' }],
    canManage: async (guildId, uid) => uid === 'u1' && guildId === 'g2',
    canManageChannels: async (guildId, uid) => uid === 'u1' && guildId === 'g2',
    addChannel: (w, name) => worldChannels.addChannel(guilds[w.guild_id], repo, w, name),
    renameChannel: (w, id, name) => worldChannels.renameChannel(guilds[w.guild_id], repo, w, id, name),
    deleteChannel: (w, id) => worldChannels.deleteChannel(guilds[w.guild_id], repo, w, id),
    deleteWorld: (w, opts) => worldChannels.deleteWorld(guilds[w.guild_id], repo, w, opts),
    restoreWorld: (guildId, snap, opts) => worldChannels.restoreWorld(guilds[guildId], repo, snap, opts),
  };
  const oauth = {
    authorizeUrl: (state) => `https://discord.example/authorize?state=${state}`,
    installUrl: (state, guildId) => `https://discord.example/install?state=${state}&guild=${guildId ?? ''}`,
    login: async () => ({ user: { id: userId, username: `user-${userId}` }, guildIds: ['g1', 'g2', 'g-not-bot'] }),
  };
  // Like the real MongoDB store, but in memory. Uses the real encryption.
  const stored = [];
  const backups = {
    async create(r, w, by) {
      const snap = r.exportWorld(w.id);
      const doc = { _id: String(stored.length).padStart(24, 'a'), guildId: w.guild_id, worldName: w.name, createdBy: by,
        createdAt: new Date(), counts: { characters: snap.characters.length, channels: snap.channels.length, messages: snap.messages.length },
        payload: sealForPublicKey(snap, w.public_key, aadFor(w.key_id)) };
      stored.push(doc);
      return doc;
    },
    async list(guildId, worldName, limit = 10) {
      return stored.filter((d) => d.guildId === guildId && (!worldName || d.worldName === worldName)).reverse().slice(0, limit);
    },
    async loadById(id, privateKey) {
      const doc = stored.find((d) => d._id === id);
      if (!doc) throw new Error('No backup with that ID.');
      try {
        return { doc, snapshot: decryptBackup(doc, privateKey) };
      } catch {
        throw new Error('Could not decrypt that backup with this key.');
      }
    },
  };
  // Give the world its category and first channel, the way /world create does.
  const category = { id: 'cat-eldoria', name: 'Eldoria', type: 4, parentId: null, async delete() { guilds.g1.channels.cache.delete('cat-eldoria'); } };
  guilds.g1.channels.cache.set(category.id, category);
  repo.setWorldCategory(world.id, category.id);
  const docks = { id: 'chan-docks', name: 'the-docks', type: 0, parentId: category.id, async delete() { guilds.g1.channels.cache.delete('chan-docks'); },
    async setName(n) { this.name = n; return this; } };
  guilds.g1.channels.cache.set(docks.id, docks);
  repo.addWorldChannel(world.id, docks.id, docks.name);
  repo.logMessage({ worldId: world.id, channelId: docks.id, discordMessageId: 'm1', authorId: 'u2', content: 'Ahoy' });

  const app = createApp({ repo, backups, bot, oauth, keys, config: { publicUrl: 'http://localhost', sessionSecret: 'x'.repeat(32) } });
  return { app, repo, world: repo.getWorldById(world.id), theirs, stored, token, guilds };
}

// A tiny browser: keeps cookies, doesn't follow redirects.
async function browser(app) {
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = new Map();
  async function req(method, path, form) {
    const headers = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    let body;
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(base + path, { method, headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return { status: res.status, location: res.headers.get('location'), text: await res.text() };
  }
  const b = {
    get: (p) => req('GET', p),
    post: (p, form = {}) => req('POST', p, { _csrf: b.csrf, ...form }),
    csrf: '',
    async page(p) {
      const r = await b.get(p);
      const m = r.text.match(/name="_csrf" value="([^"]+)"/);
      if (m) b.csrf = m[1];
      return r;
    },
    async login() {
      const r = await b.get('/login');
      const state = new URL(r.location).searchParams.get('state');
      return b.get(`/auth/callback?code=abc&state=${state}`);
    },
    close: () => server.close(),
  };
  return b;
}

test('logged out: landing page, protected pages redirect to login', async () => {
  const { app } = setup();
  const b = await browser(app);
  try {
    assert.match((await b.get('/')).text, /Log in with Discord/);
    const r = await b.get('/worlds/1');
    assert.strictEqual(r.status, 302);
    assert.strictEqual(r.location, '/login');
    assert.strictEqual((await b.get('/auth/callback?code=x&state=forged')).status, 400);
  } finally { b.close(); }
});

test('login, see your roleplays, manage characters', async () => {
  const { app, repo, world, theirs } = setup();
  const b = await browser(app);
  try {
    assert.strictEqual((await b.login()).location, '/');
    const home = await b.page('/');
    assert.match(home.text, /Eldoria/);
    assert.match(home.text, /Tavern/);
    assert.doesNotMatch(home.text, /Secret/, 'worlds in servers you are not in stay hidden');
    assert.strictEqual((await b.get('/worlds/2')).status, 404);

    const page = await b.page(`/worlds/${world.id}`);
    assert.match(page.text, /Misty &lt;b&gt;port&lt;\/b&gt;/, 'user text is escaped');

    // CSRF: a form without the token is refused.
    assert.strictEqual((await b.post(`/worlds/${world.id}/characters`, { _csrf: 'nope', name: 'Mira' })).status, 403);

    assert.strictEqual((await b.post(`/worlds/${world.id}/characters`, { name: 'Mira', bio: 'A sailor' })).status, 303);
    const mira = repo.getCharacterByName(world.id, 'Mira');
    assert.strictEqual(mira.owner_id, 'u1');
    assert.strictEqual(repo.getActiveCharacter(world.id, 'u1').id, mira.id, 'first character becomes active');
    assert.match((await b.page(`/worlds/${world.id}`)).text, /Mira has entered Eldoria/);

    await b.post(`/characters/${mira.id}/edit`, { name: 'Mira Vale', bio: 'Captain' });
    assert.strictEqual(repo.getCharacterById(mira.id).name, 'Mira Vale');
    assert.match((await b.page(`/worlds/${world.id}`)).text, /Another character|Saved Mira Vale/);

    // Someone else's character can't be touched.
    assert.strictEqual((await b.post(`/characters/${theirs.id}/edit`, { name: 'Hacked' })).status, 404);
    assert.strictEqual((await b.post(`/characters/${theirs.id}/delete`)).status, 404);
    assert.strictEqual(repo.getCharacterById(theirs.id).name, 'Bram');

    await b.post(`/characters/${mira.id}/delete`);
    assert.strictEqual(repo.getCharacterById(mira.id), undefined);
  } finally { b.close(); }
});

test('backups: creator can back up; restore into a managed server with the key', async () => {
  const { app, repo, world, stored, token, guilds } = setup();
  const { privateKey } = keys.claimKeyDelivery(repo, token);
  const b = await browser(app);
  try {
    await b.login();
    await b.page(`/worlds/${world.id}`);
    assert.match((await b.page(`/worlds/${world.id}`)).text, /never been backed up/);
    assert.strictEqual((await b.post(`/worlds/${world.id}/backups`)).status, 303);
    assert.strictEqual(stored.length, 1);
    assert.match((await b.page(`/worlds/${world.id}`)).text, /Last backup/);

    const form = await b.page(`/restore?backup=${stored[0]._id}`);
    assert.match(form.text, /New Home/, 'server you manage is a restore target');
    assert.doesNotMatch(form.text, /<option value="g1"/, 'server you do not manage is not');

    const other = require('../src/crypto').generateKeyPair().privateKey;
    const bad = await b.post('/restore', { backupId: stored[0]._id, privateKey: other, guildId: 'g2' });
    assert.strictEqual(bad.status, 303);
    assert.match((await b.page(bad.location)).text, /Couldn&#39;t restore/);
    assert.strictEqual(repo.listWorlds('g2').length, 0);
    assert.strictEqual((await b.post('/restore', { backupId: stored[0]._id, privateKey, guildId: 'g1' })).status, 403);

    const ok = await b.post('/restore', { backupId: stored[0]._id, privateKey, guildId: 'g2', name: 'Eldoria Again' });
    assert.strictEqual(ok.status, 303);
    const restored = repo.getWorldByName('g2', 'Eldoria Again');
    assert.ok(restored);
    assert.strictEqual(repo.listCharacters(restored.id)[0].name, 'Bram');
    assert.strictEqual(restored.key_id, world.key_id, 'restored world keeps the same key');
    assert.ok(restored.category_id, 'restored world gets a new category');
    assert.ok(guilds.g2.channels.cache.get(restored.category_id));
    assert.deepStrictEqual(repo.listWorldChannels(restored.id).map((c) => c.name), ['the-docks'], 'channels come back by name');
  } finally { b.close(); }
});

test('channels: the creator adds, renames and deletes them; others cannot', async () => {
  const { app, repo, world, guilds } = setup();
  const b = await browser(app);
  try {
    await b.login();
    const [docks] = repo.listWorldChannels(world.id);
    assert.match((await b.page(`/worlds/${world.id}`)).text, /#the-docks/);

    await b.post(`/worlds/${world.id}/channels`, { name: 'Night Market' });
    const market = repo.listWorldChannels(world.id).find((c) => c.name === 'night-market');
    assert.ok(market, 'added');
    assert.strictEqual(guilds.g1.channels.cache.get(market.channel_id).parentId, world.category_id, 'inside the world category');

    await b.post(`/worlds/${world.id}/channels/${market.channel_id}/rename`, { name: 'bazaar' });
    assert.strictEqual(repo.getWorldChannel(market.channel_id).name, 'bazaar');

    const unconfirmed = await b.post(`/worlds/${world.id}/channels/${market.channel_id}/delete`, {});
    assert.match((await b.page(unconfirmed.location)).text, /Tick the box/);
    assert.ok(repo.getWorldChannel(market.channel_id));
    await b.post(`/worlds/${world.id}/channels/${market.channel_id}/delete`, { confirm: 'yes' });
    assert.strictEqual(repo.getWorldChannel(market.channel_id), undefined);
    assert.strictEqual(guilds.g1.channels.cache.has(market.channel_id), false);

    // A channel outside the world can't be touched through it.
    const outside = await guilds.g1.channels.create({ name: 'general', type: 0 });
    const r = await b.post(`/worlds/${world.id}/channels/${outside.id}/delete`, { confirm: 'yes' });
    assert.match((await b.page(r.location)).text, /isn&#39;t part of/);
    assert.ok(guilds.g1.channels.cache.has(outside.id));
    assert.ok(repo.getWorldChannel(docks.channel_id));
  } finally { b.close(); }

  // u2 didn't create the world and has no Manage Channels.
  const other = setup({ userId: 'u2' });
  const b2 = await browser(other.app);
  try {
    await b2.login();
    assert.doesNotMatch((await b2.page(`/worlds/${other.world.id}`)).text, /Add channel/);
    assert.strictEqual((await b2.post(`/worlds/${other.world.id}/channels`, { name: 'sneaky' })).status, 403);
  } finally { b2.close(); }
});

test('creator can make a new key from the dashboard; others cannot', async () => {
  const { app, repo, world } = setup();
  const b = await browser(app);
  try {
    await b.login();
    assert.match((await b.page(`/worlds/${world.id}`)).text, /Make a new key/);
    const r = await b.post(`/worlds/${world.id}/newkey`);
    assert.strictEqual(r.status, 303);
    assert.match(r.location, /^\/key\/[A-Za-z0-9_-]+$/);
    assert.notStrictEqual(repo.getWorldById(world.id).key_id, world.key_id);
    assert.match((await b.page(r.location)).text, /Reveal key/);
  } finally { b.close(); }
  const other = setup({ userId: 'u2' });
  const b2 = await browser(other.app);
  try {
    await b2.login();
    assert.doesNotMatch((await b2.page(`/worlds/${other.world.id}`)).text, /Make a new key/);
    assert.strictEqual((await b2.post(`/worlds/${other.world.id}/newkey`)).status, 403);
  } finally { b2.close(); }
});

test('non-creator without Manage Server cannot back up', async () => {
  const { app, world, stored } = setup({ userId: 'u2' });
  const b = await browser(app);
  try {
    await b.login();
    const page = await b.page(`/worlds/${world.id}`);
    assert.doesNotMatch(page.text, /Back up now/);
    assert.strictEqual((await b.post(`/worlds/${world.id}/backups`)).status, 403);
    assert.strictEqual(stored.length, 0);
  } finally { b.close(); }
});

test('one-time key link: preview-safe GET, login as the right user, shown once', async () => {
  const { app, repo, token } = setup();
  const b = await browser(app);
  try {
    // A link preview (logged out GET) does not use up the link.
    assert.match((await b.get(`/key/${token}`)).text, /Log in with the Discord account/);
    assert.ok(keys.peekKeyDelivery(repo, token));

    const back = await b.login();
    assert.strictEqual(back.location, `/key/${token}`, 'login returns you to the key page');
    const ready = await b.page(`/key/${token}`);
    assert.match(ready.text, /Reveal key/);
    assert.ok(keys.peekKeyDelivery(repo, token), 'viewing does not use it up');

    const shown = await b.post(`/key/${token}`);
    assert.match(shown.text, /fxu1_[A-Za-z0-9_-]{20,}/);
    assert.match(shown.text, /Save this now/);
    assert.strictEqual((await b.get(`/key/${token}`)).status, 410, 'second visit: gone');
    assert.strictEqual((await b.post(`/key/${token}`)).status, 410);
  } finally { b.close(); }
});

test('one-time key link refuses a different Discord user', async () => {
  const { app, repo, token } = setup({ userId: 'u2' });
  const b = await browser(app);
  try {
    await b.login();
    assert.strictEqual((await b.page(`/key/${token}`)).status, 403);
    assert.strictEqual((await b.post(`/key/${token}`)).status, 403);
    assert.ok(keys.peekKeyDelivery(repo, token));
  } finally { b.close(); }
});

test('add to server: install link logs you in and shows the new server', async () => {
  const { app } = setup();
  const b = await browser(app);
  try {
    assert.match((await b.get('/')).text, /href="\/invite"/, 'landing page offers the install link');
    const r = await b.get('/invite?guild=123456789012345678');
    assert.strictEqual(r.status, 302);
    const url = new URL(r.location);
    assert.strictEqual(url.searchParams.get('guild'), '123456789012345678');
    const state = url.searchParams.get('state');
    // Discord comes back with the new server's ID; the bot hasn't seen it yet (g-not-bot).
    const back = await b.get(`/auth/callback?code=abc&state=${state}&guild_id=g-not-bot&permissions=68608`);
    assert.strictEqual(back.status, 303);
    assert.strictEqual(back.location, '/');
    assert.match((await b.page('/')).text, /fixerupper has joined your server/);
  } finally { b.close(); }
});

test('add to server: cancelling on Discord is handled kindly', async () => {
  const { app } = setup();
  const b = await browser(app);
  try {
    const state = new URL((await b.get('/invite')).location).searchParams.get('state');
    const back = await b.get(`/auth/callback?error=access_denied&state=${state}`);
    assert.strictEqual(back.status, 303);
    assert.match((await b.page('/')).text, /you cancelled on Discord/);
    // A forged cancel (wrong state) is still refused.
    assert.strictEqual((await b.get('/auth/callback?error=access_denied&state=forged')).status, 400);
  } finally { b.close(); }
});

test('deleting a world needs the creator and its name typed exactly', async () => {
  const other = setup({ userId: 'u2' });
  const b2 = await browser(other.app);
  try {
    await b2.login();
    assert.doesNotMatch((await b2.page(`/worlds/${other.world.id}`)).text, /Delete this world/);
    assert.strictEqual((await b2.post(`/worlds/${other.world.id}/delete`, { confirmName: 'Eldoria' })).status, 403);
    assert.ok(other.repo.getWorldById(other.world.id));
  } finally { b2.close(); }

  const { app, repo, world, guilds } = setup();
  const b = await browser(app);
  try {
    await b.login();
    assert.match((await b.page(`/worlds/${world.id}`)).text, /Delete this world/);
    const wrong = await b.post(`/worlds/${world.id}/delete`, { confirmName: 'eldoria' });
    assert.match((await b.page(wrong.location)).text, /Nothing was deleted/);
    assert.ok(repo.getWorldById(world.id));

    const ok = await b.post(`/worlds/${world.id}/delete`, { confirmName: 'Eldoria' });
    assert.strictEqual(ok.location, '/');
    assert.match((await b.page('/')).text, /Deleted Eldoria and its channels/);
    assert.strictEqual(repo.getWorldById(world.id), undefined);
    assert.strictEqual(guilds.g1.channels.cache.has('chan-docks'), false);
    assert.strictEqual(guilds.g1.channels.cache.has('cat-eldoria'), false);
  } finally { b.close(); }
});
