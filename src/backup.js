// Encrypted backups to a remote MongoDB.
// Each backup is one document in the "backups" collection. Only metadata needed to
// list backups (guild, world name, time, counts) is stored in the clear; the actual
// roleplay content is inside the encrypted "payload".
const { MongoClient, ObjectId } = require('mongodb');
const { encryptJson, decryptJson } = require('./crypto');

// The associated data ties a payload to the guild it came from.
const aadFor = (guildId) => `roleplay-backup:${guildId}`;

function createBackupStore({ uri, dbName, key }) {
  const client = new MongoClient(uri);
  let collection;

  async function col() {
    if (!collection) {
      await client.connect();
      collection = client.db(dbName).collection('backups');
      await collection.createIndex({ guildId: 1, worldName: 1, createdAt: -1 });
    }
    return collection;
  }

  return {
    async create(repo, world, createdBy) {
      const snapshot = repo.exportWorld(world.id);
      const doc = {
        guildId: world.guild_id,
        worldName: world.name,
        createdBy,
        createdAt: new Date(),
        counts: {
          characters: snapshot.characters.length,
          sessions: snapshot.sessions.length,
          messages: snapshot.messages.length,
        },
        payload: encryptJson(snapshot, key, aadFor(world.guild_id)),
      };
      const { insertedId } = await (await col()).insertOne(doc);
      return { id: insertedId.toString(), ...doc };
    },

    async list(guildId, worldName, limit = 10) {
      const filter = { guildId };
      if (worldName) filter.worldName = worldName;
      return (await col())
        .find(filter, { projection: { payload: 0 } })
        .sort({ createdAt: -1 })
        .limit(limit)
        .toArray();
    },

    async load(guildId, backupId) {
      if (!ObjectId.isValid(backupId)) throw new Error('That is not a valid backup ID.');
      const doc = await (await col()).findOne({ _id: new ObjectId(backupId), guildId });
      if (!doc) throw new Error('No backup with that ID in this server.');
      return { doc, snapshot: decryptJson(doc.payload, key, aadFor(guildId)) };
    },

    close: () => client.close(),
  };
}

module.exports = { createBackupStore, aadFor };
