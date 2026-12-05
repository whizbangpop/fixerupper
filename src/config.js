require('dotenv').config({ quiet: true });

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} in .env (see .env.example)`);
  return value;
}

module.exports = {
  required,
  databasePath: process.env.DATABASE_PATH || './data/roleplay.db',
  mongoDbName: process.env.MONGODB_DB || 'roleplay_backups',
};
