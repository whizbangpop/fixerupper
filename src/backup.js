// Encrypted backups to a remote MongoDB.
// Each backup is one document in the "backups" collection. Only what's needed to
// list backups (server, world name, time, counts, key fingerprint) is stored in
// the clear; the roleplay content is inside the encrypted "payload", which only
// the world's private key (held by its creator) can open.
const { MongoClient, ObjectId } = require('mongodb');
const { sealForPublicKey, openWithPrivateKey } = require('./crypto');

// Binds a payload to the key it was made for. Deliberately not tied to a server,
// so a backup can be restored into a different server.
const aadFor = (keyId) => `fixerupper-backup:${keyId}`;

// Pure helper: decrypt a backup document with a pasted private key.
function decryptBackup(doc, privateKey) {
  return openWithPrivateKey(doc.payload, privateKey, aadFor(doc.payload.keyId));
}

function createBackupStore({ uri, dbName }) {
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
      if (!world.public_key) {
        throw new Error(`**${world.name}** has no encryption key yet. Its creator can make one with \`/world newkey\`.`);
      }
      const snapshot = repo.exportWorld(world.id);
      const doc = {
        guildId: world.guild_id,
        worldName: world.name,
        keyId: world.key_id,
        createdBy,
        createdAt: new Date(),
        counts: {
          characters: snapshot.characters.length,
          channels: snapshot.channels.length,
          messages: snapshot.messages.length,
        },
        payload: sealForPublicKey(snapshot, world.public_key, aadFor(world.key_id)),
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

    // guildId is the server the backup was made in.
    async load(guildId, backupId, privateKey) {
      if (!ObjectId.isValid(backupId)) throw new Error('That is not a valid backup ID.');
      const doc = await (await col()).findOne({ _id: new ObjectId(backupId), guildId });
      if (!doc) throw new Error('No backup with that ID in this server.');
      try {
        return { doc, snapshot: decryptBackup(doc, privateKey) };
      } catch (err) {
        if (/fxu1_|doesn't match|damaged/.test(err.message)) throw err;
        throw new Error('Could not decrypt that backup with this key.');
      }
    },

    // Dashboard restore: find a backup by ID alone, from any server. Safe because
    // only the world's private key can decrypt it, and that key is the proof.
    async loadById(backupId, privateKey) {
      if (!ObjectId.isValid(backupId)) throw new Error('That is not a valid backup ID.');
      const doc = await (await col()).findOne({ _id: new ObjectId(backupId) });
      if (!doc) throw new Error('No backup with that ID.');
      try {
        return { doc, snapshot: decryptBackup(doc, privateKey) };
      } catch (err) {
        if (/fxu1_|doesn't match|damaged/.test(err.message)) throw err;
        throw new Error('Could not decrypt that backup with this key.');
      }
    },

    close: () => client.close(),
  };
}

module.exports = { createBackupStore, decryptBackup, aadFor };
