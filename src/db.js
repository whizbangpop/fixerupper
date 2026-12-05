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
  UNIQUE (guild_id, name COLLATE NOCASE)
);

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

CREATE TABLE IF NOT EXISTS sessions (
  id         INTEGER PRIMARY KEY,
  world_id   INTEGER NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  title      TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  started_by TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at   TEXT
);
-- At most one active session per channel.
CREATE UNIQUE INDEX IF NOT EXISTS one_active_session_per_channel
  ON sessions (channel_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS messages (
  id                 INTEGER PRIMARY KEY,
  session_id         INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  discord_message_id TEXT,
  author_id          TEXT NOT NULL,
  character_id       INTEGER REFERENCES characters(id) ON DELETE SET NULL,
  content            TEXT NOT NULL,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS messages_by_session ON messages (session_id, id);
`;

function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  migrate(db);
  return createRepo(db);
}

// Adds columns that newer versions introduced to databases made by older ones.
function migrate(db) {
  const worldCols = db.prepare('PRAGMA table_info(worlds)').all().map((c) => c.name);
  if (!worldCols.includes('public_key')) db.exec('ALTER TABLE worlds ADD COLUMN public_key TEXT');
  if (!worldCols.includes('key_id')) db.exec('ALTER TABLE worlds ADD COLUMN key_id TEXT');
  const charCols = db.prepare('PRAGMA table_info(characters)').all().map((c) => c.name);
  if (!charCols.includes('needs_owner')) db.exec('ALTER TABLE characters ADD COLUMN needs_owner INTEGER NOT NULL DEFAULT 0');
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

    // Characters
    createCharacter({ worldId, ownerId, name, bio = '' }) {
      const info = db
        .prepare('INSERT INTO characters (world_id, owner_id, name, bio) VALUES (?, ?, ?, ?)')
        .run(worldId, ownerId, name, bio);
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
    updateCharacter(id, { name, bio }) {
      db.prepare('UPDATE characters SET name = ?, bio = ? WHERE id = ?').run(name, bio, id);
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
    getActiveCharacter(worldId, userId) {
      return db
        .prepare(
          `SELECT c.* FROM active_characters a JOIN characters c ON c.id = a.character_id
           WHERE a.world_id = ? AND a.user_id = ?`,
        )
        .get(worldId, userId);
    },

    // Sessions
    startSession({ worldId, channelId, title, startedBy }) {
      const info = db
        .prepare('INSERT INTO sessions (world_id, channel_id, title, started_by) VALUES (?, ?, ?, ?)')
        .run(worldId, channelId, title, startedBy);
      return db.prepare('SELECT * FROM sessions WHERE id = ?').get(info.lastInsertRowid);
    },
    getActiveSession(channelId) {
      return db.prepare("SELECT * FROM sessions WHERE channel_id = ? AND status = 'active'").get(channelId);
    },
    endSession(sessionId) {
      db.prepare("UPDATE sessions SET status = 'ended', ended_at = datetime('now') WHERE id = ?").run(sessionId);
    },
    listSessions(worldId) {
      return db
        .prepare(
          `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count
           FROM sessions s WHERE world_id = ? ORDER BY started_at DESC, id DESC`,
        )
        .all(worldId);
    },

    // Messages
    logMessage({ sessionId, discordMessageId, authorId, characterId = null, content }) {
      db.prepare(
        'INSERT INTO messages (session_id, discord_message_id, author_id, character_id, content) VALUES (?, ?, ?, ?, ?)',
      ).run(sessionId, discordMessageId, authorId, characterId, content);
    },

    // Imports a channel's past messages as one ended session.
    // Each message is { discordMessageId, authorId, characterName (or null), content, createdAt }.
    // Messages already in this world (from an earlier import or live logging) are skipped,
    // so importing the same channel twice is safe. New characters go to the importer,
    // marked as needing an owner.
    importSession({ worldId, channelId, title, importedBy, messages }) {
      const run = db.transaction(() => {
        const known = new Set(
          db.prepare(
            `SELECT m.discord_message_id AS id FROM messages m JOIN sessions s ON s.id = m.session_id
             WHERE s.world_id = ? AND m.discord_message_id IS NOT NULL`,
          ).all(worldId).map((r) => r.id),
        );
        const fresh = messages.filter((m) => m.content && !known.has(m.discordMessageId));
        const result = { session: null, imported: fresh.length, duplicates: messages.length - fresh.length, created: [], existing: [] };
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

        const info = db
          .prepare(
            `INSERT INTO sessions (world_id, channel_id, title, status, started_by, started_at, ended_at)
             VALUES (?, ?, ?, 'ended', ?, ?, ?)`,
          )
          .run(worldId, channelId, title, importedBy, fresh[0].createdAt, fresh[fresh.length - 1].createdAt);
        const insert = db.prepare(
          `INSERT INTO messages (session_id, discord_message_id, author_id, character_id, content, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const m of fresh) {
          insert.run(info.lastInsertRowid, m.discordMessageId, m.authorId,
            m.characterName ? charIds.get(m.characterName.toLowerCase()) : null, m.content, m.createdAt);
        }
        result.session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(info.lastInsertRowid);
        return result;
      });
      return run();
    },

    // Backup support: everything belonging to one world, as plain objects.
    exportWorld(worldId) {
      const world = repo.getWorldById(worldId);
      if (!world) throw new Error(`World ${worldId} not found`);
      return {
        world,
        characters: db.prepare('SELECT * FROM characters WHERE world_id = ?').all(worldId),
        activeCharacters: db.prepare('SELECT * FROM active_characters WHERE world_id = ?').all(worldId),
        sessions: db.prepare('SELECT * FROM sessions WHERE world_id = ?').all(worldId),
        messages: db
          .prepare('SELECT m.* FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.world_id = ?')
          .all(worldId),
      };
    },

    // Restores a world as a NEW world (in any server) (new ids), so it never overwrites live data.
    // Restored sessions are marked ended so they don't clash with live channels.
    importWorld(snapshot, { guildId, name, restoredBy }) {
      const run = db.transaction(() => {
        const world = repo.createWorld({ guildId, name, description: snapshot.world.description, createdBy: restoredBy });
        // Keep the same key, so the creator's existing private key still opens future backups.
        if (snapshot.world.public_key) repo.setWorldKey(world.id, snapshot.world.public_key, snapshot.world.key_id);
        const charIds = new Map();
        for (const c of snapshot.characters) {
          const info = db
            .prepare('INSERT INTO characters (world_id, owner_id, name, bio, created_at, needs_owner) VALUES (?, ?, ?, ?, ?, ?)')
            .run(world.id, c.owner_id, c.name, c.bio, c.created_at, c.needs_owner ? 1 : 0);
          charIds.set(c.id, info.lastInsertRowid);
        }
        for (const a of snapshot.activeCharacters) {
          if (charIds.has(a.character_id)) repo.setActiveCharacter(world.id, a.user_id, charIds.get(a.character_id));
        }
        const sessionIds = new Map();
        for (const s of snapshot.sessions) {
          const info = db
            .prepare(
              `INSERT INTO sessions (world_id, channel_id, title, status, started_by, started_at, ended_at)
               VALUES (?, ?, ?, 'ended', ?, ?, ?)`,
            )
            .run(world.id, s.channel_id, s.title, s.started_by, s.started_at, s.ended_at ?? s.started_at);
          sessionIds.set(s.id, info.lastInsertRowid);
        }
        for (const m of snapshot.messages) {
          db.prepare(
            `INSERT INTO messages (session_id, discord_message_id, author_id, character_id, content, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          ).run(sessionIds.get(m.session_id), m.discord_message_id, m.author_id,
            m.character_id == null ? null : charIds.get(m.character_id) ?? null, m.content, m.created_at);
        }
        return world;
      });
      return run();
    },
  };
  return repo;
}

module.exports = { openDatabase };
