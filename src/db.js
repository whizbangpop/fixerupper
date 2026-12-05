// Live roleplay data, stored in a local SQLite file.
// SQLite is a single file on disk: no server to run, fast, and easy to back up.
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS worlds (
  id          INTEGER PRIMARY KEY,
  guild_id    TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  public_key  TEXT,  -- the world's backup key (public half only; the creator holds the private half)
  key_id      TEXT,  -- short fingerprint of public_key, stamped on each backup
  category_id TEXT,  -- the Discord category that IS this world; its channels belong to the world
  UNIQUE (guild_id, name COLLATE NOCASE)
);

-- The text channels inside a world's category. Discord is the source of truth;
-- this copy lets the dashboard list them and lets a restore rebuild them by name.
CREATE TABLE IF NOT EXISTS world_channels (
  channel_id TEXT PRIMARY KEY,
  world_id   INTEGER NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS world_channels_by_world ON world_channels (world_id);

-- One-time links that deliver a world's private key to its creator.
-- Only a hash of the link's token is stored, and the key is encrypted with the token.
CREATE TABLE IF NOT EXISTS key_deliveries (
  token_hash TEXT PRIMARY KEY,
  world_id   INTEGER NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL,
  sealed     TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS characters (
  id         INTEGER PRIMARY KEY,
  world_id   INTEGER NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  owner_id   TEXT NOT NULL,
  name       TEXT NOT NULL,
  bio        TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,  -- picture shown on their messages
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- 1 for characters made by an import: they're held by whoever imported them
  -- until they're handed to the player who really plays them.
  needs_owner INTEGER NOT NULL DEFAULT 0,
  UNIQUE (world_id, name COLLATE NOCASE)
);

-- Which character each player is currently speaking as, per world.
CREATE TABLE IF NOT EXISTS active_characters (
  world_id     INTEGER NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  PRIMARY KEY (world_id, user_id)
);

-- The story so far: every message fixerupper posted as a character, plus imported history.
CREATE TABLE IF NOT EXISTS messages (
  id                 INTEGER PRIMARY KEY,
  world_id           INTEGER NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  channel_id         TEXT NOT NULL,
  discord_message_id TEXT,
  author_id          TEXT NOT NULL,
  character_id       INTEGER REFERENCES characters(id) ON DELETE SET NULL,
  content            TEXT NOT NULL,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  migrateBeforeSchema(db); // runs with foreign keys off, as SQLite recommends for table rebuilds
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  migrate(db);
  return createRepo(db);
}

// Older versions grouped messages into "sessions". Messages now belong straight to
// a world and a channel, so move them across and drop the sessions table.
function migrateBeforeSchema(db) {
  const hasSessions = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get();
  if (!hasSessions) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE messages_new (
        id INTEGER PRIMARY KEY,
        world_id INTEGER NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL,
        discord_message_id TEXT,
        author_id TEXT NOT NULL,
        character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO messages_new (id, world_id, channel_id, discord_message_id, author_id, character_id, content, created_at)
        SELECT m.id, s.world_id, s.channel_id, m.discord_message_id, m.author_id, m.character_id, m.content, m.created_at
        FROM messages m JOIN sessions s ON s.id = m.session_id;
      DROP TABLE messages;
      ALTER TABLE messages_new RENAME TO messages;
      DROP TABLE sessions;
    `);
  })();
}

// Adds columns that newer versions introduced to databases made by older ones.
function migrate(db) {
  const worldCols = db.prepare('PRAGMA table_info(worlds)').all().map((c) => c.name);
  if (!worldCols.includes('public_key')) db.exec('ALTER TABLE worlds ADD COLUMN public_key TEXT');
  if (!worldCols.includes('key_id')) db.exec('ALTER TABLE worlds ADD COLUMN key_id TEXT');
  if (!worldCols.includes('category_id')) db.exec('ALTER TABLE worlds ADD COLUMN category_id TEXT');
  const charCols = db.prepare('PRAGMA table_info(characters)').all().map((c) => c.name);
  if (!charCols.includes('needs_owner')) db.exec('ALTER TABLE characters ADD COLUMN needs_owner INTEGER NOT NULL DEFAULT 0');
  if (!charCols.includes('avatar_url')) db.exec('ALTER TABLE characters ADD COLUMN avatar_url TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS messages_by_world ON messages (world_id, id)');
}

function createRepo(db) {
  const repo = {
    raw: db,

    // Worlds
    createWorld({ guildId, name, description = '', createdBy }) {
      const info = db
        .prepare('INSERT INTO worlds (guild_id, name, description, created_by) VALUES (?, ?, ?, ?)')
        .run(guildId, name, description, createdBy);
      return repo.getWorldById(info.lastInsertRowid);
    },
    getWorldById(id) {
      return db.prepare('SELECT * FROM worlds WHERE id = ?').get(id);
    },
    getWorldByName(guildId, name) {
      return db.prepare('SELECT * FROM worlds WHERE guild_id = ? AND name = ? COLLATE NOCASE').get(guildId, name);
    },
    setWorldKey(worldId, publicKey, keyId) {
      db.prepare('UPDATE worlds SET public_key = ?, key_id = ? WHERE id = ?').run(publicKey, keyId, worldId);
    },
    listWorlds(guildId) {
      return db.prepare('SELECT * FROM worlds WHERE guild_id = ? ORDER BY name').all(guildId);
    },
    // Removes a world and everything saved with it: channels list, characters, log, pending key links.
    // Backups in MongoDB are separate and are not touched.
    deleteWorld(worldId) {
      db.prepare('DELETE FROM worlds WHERE id = ?').run(worldId);
    },
    setWorldCategory(worldId, categoryId) {
      db.prepare('UPDATE worlds SET category_id = ? WHERE id = ?').run(categoryId, worldId);
    },
    getWorldByCategory(categoryId) {
      if (!categoryId) return undefined;
      return db.prepare('SELECT * FROM worlds WHERE category_id = ?').get(categoryId);
    },

    // World channels
    addWorldChannel(worldId, channelId, name) {
      db.prepare(
        `INSERT INTO world_channels (world_id, channel_id, name) VALUES (?, ?, ?)
         ON CONFLICT (channel_id) DO UPDATE SET world_id = excluded.world_id, name = excluded.name`,
      ).run(worldId, channelId, name);
    },
    renameWorldChannel(channelId, name) {
      db.prepare('UPDATE world_channels SET name = ? WHERE channel_id = ?').run(name, channelId);
    },
    // The channel's messages stay in the world's log.
    removeWorldChannel(channelId) {
      db.prepare('DELETE FROM world_channels WHERE channel_id = ?').run(channelId);
    },
    getWorldChannel(channelId) {
      return db.prepare('SELECT * FROM world_channels WHERE channel_id = ?').get(channelId);
    },
    listWorldChannels(worldId) {
      return db
        .prepare(
          `SELECT wc.*, (SELECT COUNT(*) FROM messages m WHERE m.channel_id = wc.channel_id) AS message_count
           FROM world_channels wc WHERE wc.world_id = ? ORDER BY wc.created_at, wc.rowid`,
        )
        .all(worldId);
    },

    // Characters
    createCharacter({ worldId, ownerId, name, bio = '', avatarUrl = null }) {
      const info = db
        .prepare('INSERT INTO characters (world_id, owner_id, name, bio, avatar_url) VALUES (?, ?, ?, ?, ?)')
        .run(worldId, ownerId, name, bio, avatarUrl);
      return db.prepare('SELECT * FROM characters WHERE id = ?').get(info.lastInsertRowid);
    },
    getCharacterByName(worldId, name) {
      return db.prepare('SELECT * FROM characters WHERE world_id = ? AND name = ? COLLATE NOCASE').get(worldId, name);
    },
    listCharacters(worldId) {
      return db.prepare('SELECT * FROM characters WHERE world_id = ? ORDER BY name').all(worldId);
    },
    getCharacterById(id) {
      return db.prepare('SELECT * FROM characters WHERE id = ?').get(id);
    },
    // Leave avatarUrl undefined to keep the current picture; pass null to remove it.
    updateCharacter(id, { name, bio, avatarUrl }) {
      const current = repo.getCharacterById(id);
      db.prepare('UPDATE characters SET name = ?, bio = ?, avatar_url = ? WHERE id = ?')
        .run(name ?? current.name, bio ?? current.bio, avatarUrl === undefined ? current.avatar_url : avatarUrl, id);
      return repo.getCharacterById(id);
    },
    // Hands a character to another player. Whoever held it stops playing it, and if the
    // new owner isn't playing anyone in this world yet, it becomes their active character.
    reassignCharacter(id, newOwnerId) {
      const run = db.transaction(() => {
        const character = repo.getCharacterById(id);
        if (!character) throw new Error(`Character ${id} not found`);
        db.prepare('UPDATE characters SET owner_id = ?, needs_owner = 0 WHERE id = ?').run(newOwnerId, id);
        db.prepare('DELETE FROM active_characters WHERE character_id = ? AND user_id != ?').run(id, newOwnerId);
        if (!repo.getActiveCharacter(character.world_id, newOwnerId)) {
          repo.setActiveCharacter(character.world_id, newOwnerId, id);
        }
        return repo.getCharacterById(id);
      });
      return run();
    },
    // Imported characters still held by this user, waiting to be handed to their real players.
    listCharactersNeedingOwner(worldId, holderId) {
      return db
        .prepare('SELECT * FROM characters WHERE world_id = ? AND owner_id = ? AND needs_owner = 1 ORDER BY name COLLATE NOCASE')
        .all(worldId, holderId);
    },
    // Messages already written as this character stay in the log, just untagged.
    deleteCharacter(id) {
      db.prepare('DELETE FROM characters WHERE id = ?').run(id);
    },

    // Dashboard: worlds across several servers, with how many characters a user has in each.
    listWorldsInGuilds(guildIds, userId) {
      if (!guildIds.length) return [];
      const marks = guildIds.map(() => '?').join(', ');
      return db
        .prepare(
          `SELECT w.*,
             (SELECT COUNT(*) FROM characters c WHERE c.world_id = w.id) AS character_count,
             (SELECT COUNT(*) FROM characters c WHERE c.world_id = w.id AND c.owner_id = ?) AS my_character_count
           FROM worlds w WHERE w.guild_id IN (${marks}) ORDER BY w.name COLLATE NOCASE`,
        )
        .all(userId, ...guildIds);
    },
    setActiveCharacter(worldId, userId, characterId) {
      db.prepare(
        `INSERT INTO active_characters (world_id, user_id, character_id) VALUES (?, ?, ?)
         ON CONFLICT (world_id, user_id) DO UPDATE SET character_id = excluded.character_id`,
      ).run(worldId, userId, characterId);
    },
    clearActiveCharacter(worldId, userId) {
      db.prepare('DELETE FROM active_characters WHERE world_id = ? AND user_id = ?').run(worldId, userId);
    },
    getActiveCharacter(worldId, userId) {
      return db
        .prepare(
          `SELECT c.* FROM active_characters a JOIN characters c ON c.id = a.character_id
           WHERE a.world_id = ? AND a.user_id = ?`,
        )
        .get(worldId, userId);
    },

    // Messages
    logMessage({ worldId, channelId, discordMessageId, authorId, characterId = null, content }) {
      db.prepare(
        `INSERT INTO messages (world_id, channel_id, discord_message_id, author_id, character_id, content)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(worldId, channelId, discordMessageId, authorId, characterId, content);
    },
    countMessages(worldId) {
      return db.prepare('SELECT COUNT(*) AS n FROM messages WHERE world_id = ?').get(worldId).n;
    },

    // Imports a channel's past messages into a world's log.
    // Each message is { discordMessageId, authorId, characterName (or null), content, createdAt }.
    // Messages already in this world (from an earlier import or live logging) are skipped,
    // so importing the same channel twice is safe. New characters go to the importer,
    // marked as needing an owner.
    importMessages({ worldId, channelId, importedBy, messages }) {
      const run = db.transaction(() => {
        const known = new Set(
          db.prepare('SELECT discord_message_id AS id FROM messages WHERE world_id = ? AND discord_message_id IS NOT NULL')
            .all(worldId).map((r) => r.id),
        );
        const fresh = messages.filter((m) => m.content && !known.has(m.discordMessageId));
        const result = { imported: fresh.length, duplicates: messages.length - fresh.length, created: [], existing: [] };
        if (!fresh.length) return result;

        const charIds = new Map(); // lower-cased name -> character id
        for (const m of fresh) {
          if (!m.characterName) continue;
          const key = m.characterName.toLowerCase();
          if (charIds.has(key)) continue;
          let character = repo.getCharacterByName(worldId, m.characterName);
          if (character) {
            result.existing.push(character);
          } else {
            const info = db
              .prepare('INSERT INTO characters (world_id, owner_id, name, needs_owner) VALUES (?, ?, ?, 1)')
              .run(worldId, importedBy, m.characterName);
            character = repo.getCharacterById(info.lastInsertRowid);
            result.created.push(character);
          }
          charIds.set(key, character.id);
        }

        const insert = db.prepare(
          `INSERT INTO messages (world_id, channel_id, discord_message_id, author_id, character_id, content, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const m of fresh) {
          insert.run(worldId, channelId, m.discordMessageId, m.authorId,
            m.characterName ? charIds.get(m.characterName.toLowerCase()) : null, m.content, m.createdAt);
        }
        return result;
      });
      return run();
    },

    // Backup support: everything belonging to one world, as plain objects.
    exportWorld(worldId) {
      const world = repo.getWorldById(worldId);
      if (!world) throw new Error(`World ${worldId} not found`);
      return {
        format: 2,
        world,
        characters: db.prepare('SELECT * FROM characters WHERE world_id = ?').all(worldId),
        activeCharacters: db.prepare('SELECT * FROM active_characters WHERE world_id = ?').all(worldId),
        channels: db.prepare('SELECT channel_id, name, created_at FROM world_channels WHERE world_id = ? ORDER BY created_at, rowid').all(worldId),
        messages: db.prepare('SELECT * FROM messages WHERE world_id = ? ORDER BY id').all(worldId),
      };
    },

    // Restores a world as a NEW world (in any server), with new ids, so it never overwrites
    // live data. It has no Discord category yet: the caller makes one and its channels
    // (see worldChannels.rebuildWorld), then calls moveChannelMessages for each.
    // Backups from before channels existed carry "sessions" instead; their channels
    // come back as one channel each.
    importWorld(snapshot, { guildId, name, restoredBy }) {
      const run = db.transaction(() => {
        const world = repo.createWorld({ guildId, name, description: snapshot.world.description, createdBy: restoredBy });
        // Keep the same key, so the creator's existing private key still opens future backups.
        if (snapshot.world.public_key) repo.setWorldKey(world.id, snapshot.world.public_key, snapshot.world.key_id);
        const charIds = new Map();
        for (const c of snapshot.characters) {
          const info = db
            .prepare('INSERT INTO characters (world_id, owner_id, name, bio, avatar_url, created_at, needs_owner) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(world.id, c.owner_id, c.name, c.bio, c.avatar_url ?? null, c.created_at, c.needs_owner ? 1 : 0);
          charIds.set(c.id, info.lastInsertRowid);
        }
        for (const a of snapshot.activeCharacters) {
          if (charIds.has(a.character_id)) repo.setActiveCharacter(world.id, a.user_id, charIds.get(a.character_id));
        }
        const sessionChannel = new Map((snapshot.sessions ?? []).map((s) => [s.id, s.channel_id]));
        const insert = db.prepare(
          `INSERT INTO messages (world_id, channel_id, discord_message_id, author_id, character_id, content, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const m of snapshot.messages) {
          insert.run(world.id, m.channel_id ?? sessionChannel.get(m.session_id) ?? 'unknown', m.discord_message_id, m.author_id,
            m.character_id == null ? null : charIds.get(m.character_id) ?? null, m.content, m.created_at);
        }
        return world;
      });
      return run();
    },

    // The channels a restored world should get back: from the backup's channel list, or,
    // for older backups, one per channel its sessions used (named after the first session).
    channelsToRebuild(snapshot) {
      if (snapshot.channels?.length) return snapshot.channels.map((c) => ({ oldId: c.channel_id, name: c.name }));
      const seen = new Map();
      for (const s of snapshot.sessions ?? []) if (!seen.has(s.channel_id)) seen.set(s.channel_id, s.title);
      for (const m of snapshot.messages ?? []) if (m.channel_id && !seen.has(m.channel_id)) seen.set(m.channel_id, 'roleplay');
      return [...seen].map(([oldId, name]) => ({ oldId, name }));
    },

    // After a restore made new channels: point old messages at the new channel.
    moveChannelMessages(worldId, oldChannelId, newChannelId) {
      db.prepare('UPDATE messages SET channel_id = ? WHERE world_id = ? AND channel_id = ?').run(newChannelId, worldId, oldChannelId);
    },
  };
  return repo;
}

module.exports = { openDatabase };
