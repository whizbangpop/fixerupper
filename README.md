# fixerupper

**fixerupper** is a Discord bot (discord.js v14) for running text roleplays across worlds and
sessions, with encrypted backups to MongoDB. See [DESIGN.md](DESIGN.md) for
how it fits together.

## Setup

You need **Node.js 20 or newer**.

1. **Create the bot** at https://discord.com/developers/applications
   - New Application named `fixerupper` (all lowercase), then the **Bot** tab: copy the token (Reset Token).
   - On the same tab, turn on **Message Content Intent** (needed to log messages).
   - **OAuth2 > URL Generator**: tick `bot` and `applications.commands`, then
     permissions *View Channels*, *Send Messages*, *Read Message History*.
     Open the URL to invite the bot to your server.
2. **Install**: `npm install`
3. **Configure**: copy `.env.example` to `.env` and fill it in.
   - `DISCORD_CLIENT_ID` is the Application ID on the General Information page.
   - `DISCORD_GUILD_ID` (optional): right-click your server with Developer Mode
     on, Copy Server ID. Commands then appear instantly while you test.
   - For backups: a MongoDB connection string (a free MongoDB Atlas cluster
     works).
   - `PUBLIC_URL`: the web address where the bot's one-time key links can be
     opened. `http://localhost:3000` is fine while testing on your own computer.
4. **Register commands**: `npm run deploy` (again whenever you change a command).
5. **Run**: `npm start`

Backups are optional: without `MONGODB_URI` the bot runs and `/backup` just
says it isn't set up.

Each world gets its own encryption key. Its creator receives it once, through
a private one-time link, and fixerupper keeps no copy. See
[DESIGN.md](DESIGN.md#encryption-keys-one-per-world).

## Try it

```
/world create name:Eldoria description:A misty port city
   -> open the private link and save your key
/character create world:Eldoria name:Mira
/session start world:Eldoria title:Arrival
...write some roleplay...
/session end
/backup create world:Eldoria
```

## Layout

```
src/index.js            bot startup, command routing, message logging
src/deploy-commands.js  registers slash commands with Discord
src/commands/           one file per slash command
src/db.js               SQLite tables and queries
src/crypto.js           encryption (X25519 + AES-256-GCM)
src/keys.js             per-world keys and one-time links
src/web/keyServer.js    the one-time link page
src/backup.js           MongoDB backup store
test/                   npm test
```

## Licence

fixerupper is free software under the [GNU Affero General Public License v3.0](LICENSE). If you run a changed version for other people, the AGPL asks you to share your changes too; `/about` links to the source.
