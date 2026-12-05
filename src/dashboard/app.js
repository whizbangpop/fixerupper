// The web dashboard: an Express app that runs inside the bot's process, so it
// reads the same SQLite database and uses the same backup store as the bot.
//
// Everything it needs is passed in (rather than required directly) so the
// tests can hand it fakes instead of a real Discord connection.
const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const cookieSession = require('cookie-session');
const views = require('./views');

const STATIC_DIR = path.join(__dirname, 'public');
const WEEK = 7 * 24 * 60 * 60 * 1000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {object} deps
 * @param {object} deps.repo      the SQLite repo from src/db.js
 * @param {object|null} deps.backups  the backup store from src/backup.js, or null if backups are off
 * @param {object} deps.bot       { guilds(), canManage(), canManageChannels(), addChannel(), renameChannel(),
 *                                  deleteChannel(), restoreWorld() }; see botFromClient in ./index.js
 * @param {object} deps.oauth     from discord-oauth.js
 * @param {object} deps.keys    src/keys.js (per-world keys and one-time links)
 * @param {object} deps.config    { publicUrl, sessionSecret }
 */
function createApp({ repo, backups, bot, oauth, keys, config }) {
  const app = express();
  const secure = config.publicUrl.startsWith('https://');
  // Behind a reverse proxy (Caddy, nginx, a hosting platform) that handles HTTPS,
  // this lets Express trust it so secure cookies still work.
  if (secure) app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' https:; script-src 'none'; frame-ancestors 'none'; form-action 'self' https://discord.com",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  app.use('/static', express.static(STATIC_DIR, { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: false, limit: '20kb' }));

  // The login is kept in a signed cookie: the browser holds it, and the
  // signature (made with SESSION_SECRET) means nobody can edit it to pretend to be someone else.
  app.use(cookieSession({
    name: 'fxu',
    secret: config.sessionSecret,
    maxAge: WEEK,
    httpOnly: true,
    sameSite: 'lax',
    secure,
  }));

  // Helpers available in every route.
  app.use((req, res, next) => {
    const s = req.session;
    if (!s.csrf) s.csrf = crypto.randomBytes(18).toString('base64url');
    req.user = s.user ?? null;
    res.page = (title, body, status = 200) => {
      const flash = s.flash;
      s.flash = null;
      res.status(status).type('html').send(views.layout({ title, user: req.user, csrf: s.csrf, body, flash }));
    };
    res.flashTo = (url, kind, text) => {
      s.flash = { kind, text };
      res.redirect(303, url);
    };
    next();
  });

  // Every form carries a hidden token that only our own pages know, so another
  // website can't make your browser submit forms here ("CSRF").
  app.use((req, res, next) => {
    if (req.method !== 'POST') return next();
    const sent = Buffer.from(String(req.body?._csrf ?? ''));
    const expected = Buffer.from(req.session.csrf);
    if (sent.length !== expected.length || !crypto.timingSafeEqual(sent, expected)) {
      throw new HttpError(403, 'That form had expired. Go back, refresh the page and try again.');
    }
    next();
  });

  const requireLogin = (req, res, next) => {
    if (!req.user) {
      req.session.returnTo = req.originalUrl;
      return res.redirect('/login');
    }
    next();
  };

  // Servers that both the user and the bot are in, right now.
  function sharedServers(req) {
    const mine = new Set(req.session.guildIds ?? []);
    return bot.guilds().filter((g) => mine.has(g.id));
  }

  function loadWorld(req, id) {
    const world = repo.getWorldById(Number(id));
    const server = world && sharedServers(req).find((g) => g.id === world.guild_id);
    if (!server) throw new HttpError(404, "That world doesn't exist, or you're not in its server.");
    return { world, server };
  }

  function loadOwnCharacter(req) {
    const character = repo.getCharacterById(Number(req.params.id));
    if (!character || character.owner_id !== req.user.id) throw new HttpError(404, 'No such character of yours.');
    const { world } = loadWorld(req, character.world_id);
    return { character, world };
  }

  const canBackUp = async (world, userId) => world.created_by === userId || bot.canManage(world.guild_id, userId);

  function cleanName(value) {
    const name = String(value ?? '').trim();
    if (!name || name.length > 64) throw new HttpError(400, 'Names must be 1 to 64 characters.');
    return name;
  }
  const cleanBio = (value) => String(value ?? '').trim().slice(0, 1000);
  function cleanAvatar(value) {
    const url = String(value ?? '').trim();
    if (!url) return null;
    if (!/^https:\/\/\S+$/i.test(url) || url.length > 500) throw new HttpError(400, 'The picture must be an https:// link to an image.');
    return url;
  }
  const canDeleteWorld = async (world, userId) => world.created_by === userId || bot.canManage(world.guild_id, userId);
  const canManageChannels = async (world, userId) => world.created_by === userId || bot.canManageChannels(world.guild_id, userId);

  // ---------- Logging in and out ----------

  app.get('/login', (req, res) => {
    const state = crypto.randomBytes(18).toString('base64url');
    req.session.oauthState = state;
    res.redirect(oauth.authorizeUrl(state));
  });

  // "Add to server". The Developer Portal's Custom URL install link points here
  // (Installation > Install Link > Custom URL = PUBLIC_URL/invite). It adds the bot
  // and logs the person in at the same time. ?guild=<server ID> preselects a server.
  app.get('/invite', (req, res) => {
    const state = crypto.randomBytes(18).toString('base64url');
    req.session.oauthState = state;
    res.redirect(oauth.installUrl(state, typeof req.query.guild === 'string' ? req.query.guild : undefined));
  });

  app.get('/auth/callback', async (req, res) => {
    const { code, state, error } = req.query;
    const expected = req.session.oauthState;
    // Pressing "Cancel" on Discord's page comes back with ?error=access_denied.
    if (error && state && state === expected) {
      req.session.oauthState = null;
      return res.flashTo('/', 'error', 'Nothing was changed: you cancelled on Discord.');
    }
    if (!code || !state || state !== expected) {
      throw new HttpError(400, 'Login link was stale. Please try logging in again.');
    }
    const { user, guildIds } = await oauth.login(String(code));
    const botGuilds = new Set(bot.guilds().map((g) => g.id));
    // After an install, Discord adds ?guild_id=. The bot may not have heard about
    // its new server yet, so keep that one even if it isn't in the list above.
    const added = typeof req.query.guild_id === 'string' && guildIds.includes(req.query.guild_id) ? req.query.guild_id : null;
    const returnTo = req.session.returnTo;
    // Start a fresh session on login, keeping only what we need.
    req.session = {
      user,
      guildIds: guildIds.filter((id) => botGuilds.has(id) || id === added),
      csrf: crypto.randomBytes(18).toString('base64url'),
    };
    if (added) {
      req.session.flash = { kind: 'success', text: 'fixerupper has joined your server. Start a roleplay there with /world create.' };
      return res.redirect(303, '/');
    }
    const safe = typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//');
    res.redirect(safe ? returnTo : '/');
  });

  app.post('/logout', (req, res) => {
    req.session = null;
    res.redirect(303, '/');
  });

  // ---------- Roleplays ----------

  app.get('/', (req, res) => {
    if (!req.user) return res.page('Welcome', views.landing());
    const servers = sharedServers(req);
    const worlds = repo.listWorldsInGuilds(servers.map((g) => g.id), req.user.id);
    res.page('Your roleplays', views.home({
      servers: servers
        .map((g) => ({ ...g, worlds: worlds.filter((w) => w.guild_id === g.id) }))
        .sort((a, b) => b.worlds.length - a.worlds.length || a.name.localeCompare(b.name)),
    }));
  });

  app.get('/worlds/:id', requireLogin, async (req, res) => {
    const { world, server } = loadWorld(req, req.params.id);
    const userId = req.user.id;
    const [allowed, manageChannels, canDelete] = await Promise.all([
      canBackUp(world, userId), canManageChannels(world, userId), canDeleteWorld(world, userId)]);
    let list = [];
    if (backups) {
      try {
        list = await backups.list(world.guild_id, world.name, allowed ? 10 : 1);
      } catch (err) {
        console.error('Dashboard: could not list backups:', err.message);
      }
    }
    res.page(world.name, views.world({
      world,
      serverName: server.name,
      characters: repo.listCharacters(world.id),
      activeId: repo.getActiveCharacter(world.id, userId)?.id,
      channels: repo.listWorldChannels(world.id),
      canManageChannels: manageChannels,
      canDelete,
      messageCount: repo.countMessages(world.id),
      backups: { enabled: Boolean(backups), list },
      canBackUp: allowed,
      isCreator: world.created_by === userId,
      userId,
      csrf: req.session.csrf,
    }));
  });

  // ---------- Characters ----------

  app.post('/worlds/:id/characters', requireLogin, (req, res) => {
    const { world } = loadWorld(req, req.params.id);
    const name = cleanName(req.body.name);
    const back = `/worlds/${world.id}`;
    if (repo.getCharacterByName(world.id, name)) return res.flashTo(back, 'error', `${name} already exists in ${world.name}.`);
    const character = repo.createCharacter({
      worldId: world.id, ownerId: req.user.id, name, bio: cleanBio(req.body.bio), avatarUrl: cleanAvatar(req.body.avatar),
    });
    // Same rule as the bot: your first character in a world becomes the one you play.
    if (!repo.getActiveCharacter(world.id, req.user.id)) repo.setActiveCharacter(world.id, req.user.id, character.id);
    res.flashTo(back, 'success', `${name} has entered ${world.name}.`);
  });

  app.post('/characters/:id/edit', requireLogin, (req, res) => {
    const { character, world } = loadOwnCharacter(req);
    const name = cleanName(req.body.name);
    const back = `/worlds/${world.id}`;
    const clash = repo.getCharacterByName(world.id, name);
    if (clash && clash.id !== character.id) return res.flashTo(back, 'error', `Another character is already called ${name}.`);
    repo.updateCharacter(character.id, { name, bio: cleanBio(req.body.bio), avatarUrl: cleanAvatar(req.body.avatar) });
    res.flashTo(back, 'success', `Saved ${name}.`);
  });

  app.post('/characters/:id/use', requireLogin, (req, res) => {
    const { character, world } = loadOwnCharacter(req);
    repo.setActiveCharacter(world.id, req.user.id, character.id);
    res.flashTo(`/worlds/${world.id}`, 'success', `You're now playing ${character.name} in ${world.name}.`);
  });

  app.post('/worlds/:id/play-as-myself', requireLogin, (req, res) => {
    const { world } = loadWorld(req, req.params.id);
    repo.clearActiveCharacter(world.id, req.user.id);
    res.flashTo(`/worlds/${world.id}`, 'success', `You're writing as yourself in ${world.name} now.`);
  });

  app.post('/characters/:id/delete', requireLogin, (req, res) => {
    const { character, world } = loadOwnCharacter(req);
    repo.deleteCharacter(character.id);
    res.flashTo(`/worlds/${world.id}`, 'success', `Deleted ${character.name}. Their old messages stay in the log.`);
  });

  // ---------- Channels ----------
  // Same rules as /channel: the world's creator, or someone with Manage Channels.

  async function loadManagedWorld(req) {
    const found = loadWorld(req, req.params.id);
    if (!(await canManageChannels(found.world, req.user.id))) {
      throw new HttpError(403, "Only the world's creator, or someone with Manage Channels, can change its channels.");
    }
    return found;
  }

  // Runs a Discord change and comes back to the world page with how it went.
  async function channelChange(res, world, work, success) {
    try {
      const result = await work();
      res.flashTo(`/worlds/${world.id}`, 'success', success(result));
    } catch (err) {
      console.error('Dashboard channel change failed:', err.message);
      res.flashTo(`/worlds/${world.id}`, 'error', `Discord said no: ${err.message.replace(/\*\*/g, '')}`);
    }
  }

  app.post('/worlds/:id/channels', requireLogin, async (req, res) => {
    const { world } = await loadManagedWorld(req);
    await channelChange(res, world, () => bot.addChannel(world, req.body.name), (c) => `Added #${c.name}.`);
  });

  app.post('/worlds/:id/channels/:channelId/rename', requireLogin, async (req, res) => {
    const { world } = await loadManagedWorld(req);
    await channelChange(res, world, () => bot.renameChannel(world, String(req.params.channelId), req.body.name), (c) => `Renamed to #${c.name}.`);
  });

  app.post('/worlds/:id/channels/:channelId/delete', requireLogin, async (req, res) => {
    const { world } = await loadManagedWorld(req);
    if (req.body.confirm !== 'yes') return res.flashTo(`/worlds/${world.id}`, 'error', 'Tick the box to confirm you want to delete the channel.');
    await channelChange(res, world, () => bot.deleteChannel(world, String(req.params.channelId)),
      (c) => `Deleted #${c.name}. Its story is still in the world's log.`);
  });

  // Deleting a world: the creator or someone with Manage Server, after typing its name.
  app.post('/worlds/:id/delete', requireLogin, async (req, res) => {
    const { world } = loadWorld(req, req.params.id);
    if (!(await canDeleteWorld(world, req.user.id))) {
      throw new HttpError(403, "Only the world's creator, or someone with Manage Server, can delete it.");
    }
    if (String(req.body.confirmName ?? '').trim() !== world.name) {
      return res.flashTo(`/worlds/${world.id}`, 'error', `Nothing was deleted: type the world's name exactly (${world.name}) to confirm.`);
    }
    const keepChannels = req.body.keepChannels === 'yes';
    try {
      await bot.deleteWorld(world, { keepChannels });
    } catch (err) {
      console.error('Dashboard world delete failed:', err.message);
      return res.flashTo(`/worlds/${world.id}`, 'error', `Couldn't delete it: ${err.message}. Nothing was removed; check fixerupper has Manage Channels.`);
    }
    res.flashTo('/', 'success', keepChannels
      ? `Deleted ${world.name}. Its channels are still in Discord as ordinary channels.`
      : `Deleted ${world.name} and its channels.`);
  });

  // ---------- Backups and restore ----------

  app.post('/worlds/:id/backups', requireLogin, async (req, res) => {
    const { world } = loadWorld(req, req.params.id);
    const back = `/worlds/${world.id}`;
    if (!backups) return res.flashTo(back, 'error', "Backups aren't set up on this bot.");
    if (!(await canBackUp(world, req.user.id))) throw new HttpError(403, 'Only the world creator or someone with Manage Server can back up.');
    try {
      await backups.create(repo, world, req.user.id);
      res.flashTo(back, 'success', 'Backed up. Encrypted and stored.');
    } catch (err) {
      console.error('Dashboard backup failed:', err);
      res.flashTo(back, 'error', `Backup failed: ${err.message}`);
    }
  });

  // Same as /world newkey: only the creator, and they're sent straight to the one-time link.
  app.post('/worlds/:id/newkey', requireLogin, (req, res) => {
    const { world } = loadWorld(req, req.params.id);
    if (world.created_by !== req.user.id) throw new HttpError(403, 'Only the person who created this world can change its key.');
    const { url } = keys.issueWorldKey(repo, world.id, req.user.id);
    res.redirect(303, new URL(url).pathname);
  });

  // Servers where this person may restore into: the bot is there and they have Manage Server.
  async function restoreTargets(req) {
    const servers = sharedServers(req);
    const ok = await Promise.all(servers.map((g) => bot.canManage(g.id, req.user.id)));
    return servers.filter((_, i) => ok[i]);
  }

  app.get('/restore', requireLogin, async (req, res) => {
    const targets = backups ? await restoreTargets(req) : [];
    let recent = [];
    for (const g of targets) {
      try {
        recent.push(...(await backups.list(g.id, undefined, 5)).map((b) => ({ ...b, serverName: g.name })));
      } catch (err) {
        console.error('Dashboard: could not list backups:', err.message);
      }
    }
    recent = recent.sort((a, b) => b.createdAt - a.createdAt).slice(0, 15);
    res.page('Restore', views.restore({
      enabled: Boolean(backups),
      backupId: String(req.query.backup ?? ''),
      targets,
      recent,
      csrf: req.session.csrf,
    }));
  });

  app.post('/restore', requireLogin, async (req, res) => {
    if (!backups) throw new HttpError(400, "Backups aren't set up on this bot.");
    const { backupId, privateKey, guildId } = req.body;
    const target = (await restoreTargets(req)).find((g) => g.id === guildId);
    if (!target) throw new HttpError(403, 'You need Manage Server in the server you restore into.');
    let loaded;
    try {
      // Having the world's private key is what proves you may restore it,
      // so this looks the backup up by ID alone, from any server.
      loaded = await backups.loadById(String(backupId).trim(), String(privateKey).trim());
    } catch (err) {
      return res.flashTo(`/restore?backup=${encodeURIComponent(backupId)}`, 'error', `Couldn't restore: ${err.message}`);
    }
    const { doc, snapshot } = loaded;
    const date = doc.createdAt.toISOString().slice(0, 10);
    const name = req.body.name ? cleanName(req.body.name) : `${doc.worldName} (restored ${date})`;
    if (repo.getWorldByName(target.id, name)) {
      return res.flashTo(`/restore?backup=${encodeURIComponent(backupId)}`, 'error', `${target.name} already has a world called ${name}. Pick another name.`);
    }
    const { world, rebuilt } = await bot.restoreWorld(target.id, snapshot, { name, restoredBy: req.user.id });
    if (!rebuilt) {
      return res.flashTo(`/worlds/${world.id}`, 'error',
        `Restored ${world.name}, but fixerupper couldn't create its category and channels in ${target.name}. Give it Manage Channels.`);
    }
    res.flashTo(`/worlds/${world.id}`, 'success', `Restored as a new world in ${target.name}, with its channels.`);
  });

  // ---------- One-time key links ----------
  // Discord fetches links to show previews, so opening the page (GET) must never
  // use the link up. Only pressing "Reveal key" (a POST) does.

  const noStore = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };

  app.get('/key/:token', noStore, (req, res) => {
    const pending = keys.peekKeyDelivery(repo, req.params.token);
    const csrf = req.session.csrf;
    if (!pending) return res.page('Key link', views.keyPage({ state: 'gone' }), 410);
    if (!req.user) {
      req.session.returnTo = req.originalUrl;
      return res.page('Key link', views.keyPage({ state: 'login' }));
    }
    if (req.user.id !== pending.userId) return res.page('Key link', views.keyPage({ state: 'wrong-user' }), 403);
    const worldName = repo.getWorldById(pending.worldId)?.name ?? 'your world';
    res.page('Key link', views.keyPage({ state: 'ready', csrf, token: req.params.token, worldName }));
  });

  app.post('/key/:token', noStore, requireLogin, (req, res) => {
    const pending = keys.peekKeyDelivery(repo, req.params.token);
    if (!pending) return res.page('Key link', views.keyPage({ state: 'gone' }), 410);
    if (req.user.id !== pending.userId) return res.page('Key link', views.keyPage({ state: 'wrong-user' }), 403);
    const claimed = keys.claimKeyDelivery(repo, req.params.token);
    if (!claimed) return res.page('Key link', views.keyPage({ state: 'gone' }), 410);
    const worldName = repo.getWorldById(claimed.worldId)?.name ?? 'your world';
    res.page('Your key', views.keyPage({ state: 'shown', privateKey: claimed.privateKey, worldName }));
  });

  // ---------- Errors ----------

  app.use((req, res) => res.page('Not found', views.error({ status: 404, message: "There's nothing here." }), 404));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) console.error('Dashboard error:', err);
    const message = status >= 500 ? 'The dashboard hit a problem. Check the bot logs.' : err.message;
    res.page('Error', views.error({ status, message }), status);
  });

  return app;
}

module.exports = { createApp, HttpError };
