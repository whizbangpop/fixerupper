# fixerupper

**fixerupper** is a Discord bot (discord.js v14) for running text roleplays.
Each world is a Discord category with its own channels, players post as their
characters, and the story can be backed up, encrypted, to MongoDB. See [DESIGN.md](DESIGN.md) for
how it fits together.

## Setup

You need **Node.js 20 or newer**.

1. **Create the bot** at https://discord.com/developers/applications
   - New Application named `fixerupper` (all lowercase), then the **Bot** tab: copy the token (Reset Token).
   - On the same tab, turn on **Message Content Intent** (needed to repost messages as characters).
   - The bot adds itself to servers through its own install link; see
     [Install link](#install-link-add-to-server) below once it's running.
2. **Install**: `npm install`
3. **Configure**: copy `.env.example` to `.env` and fill it in.
   - `DISCORD_CLIENT_ID` is the Application ID on the General Information page.
   - `DISCORD_GUILD_ID` (optional): right-click your server with Developer Mode
     on, Copy Server ID. Commands then appear instantly while you test.
   - For backups: a MongoDB connection string (a free MongoDB Atlas cluster
     works).
   - `PUBLIC_URL`: the web address where the bot's one-time key links can be
     opened. `http://localhost:3000` is fine while testing on your own computer.
   - Dashboard (optional): see [The dashboard](#the-dashboard) below.
4. **Register commands**: `npm run deploy` (again whenever you change a command).
   With `DISCORD_GUILD_ID` set, commands go to that one server and appear
   instantly; without it they go to every server, which can take a while.
   Either way the script empties the other list, because a command in both
   shows up twice. If you still see doubles, run `npm run commands:clear`
   then `npm run deploy`.
5. **Run**: `npm start`, then open `PUBLIC_URL/invite` (for example
   `http://localhost:3000/invite`) and pick your server to add the bot.

Backups are optional: without `MONGODB_URI` the bot runs and `/backup` just
says it isn't set up.

Each world gets its own encryption key. Its creator receives it once, through
a private one-time link, and fixerupper keeps no copy. See
[DESIGN.md](DESIGN.md#encryption-keys-one-per-world).

## The dashboard

A website where people log in with their Discord account and can:

- see every roleplay (world) in the servers they share with fixerupper, and which ones they have characters in
- see when each world was last backed up, and back up now (world creator or Manage Server)
- create, edit, switch and delete their own characters
- restore a backup into **any** server where they have Manage Server, by pasting the world's key
- open the one-time key links (they must be logged in as the person the link was sent to)

To turn it on:

1. In the Developer Portal, open your app, then **OAuth2**:
   - copy the **Client Secret** into `DISCORD_CLIENT_SECRET` in `.env`;
   - under **Redirects**, add `PUBLIC_URL` followed by `/auth/callback`,
     for example `http://localhost:3000/auth/callback`.
2. Run `npm run secret` and paste the result into `SESSION_SECRET`.
3. `npm start`, then open `PUBLIC_URL` in your browser.

For other people to use it, `PUBLIC_URL` must be an `https://` address that
reaches port `PORT` on the bot's machine (for example through a reverse proxy
like Caddy, or your host's web service settings). Without the dashboard set up,
the bot still serves the key links on their own.

## Install link (Add to server)

fixerupper serves its own install link at `PUBLIC_URL/invite`. It sends people
to Discord with the right permissions already ticked (*View Channels*, *Send
Messages*, *Read Message History*, *Manage Channels*, *Manage Webhooks*,
*Manage Messages*, *Attach Files*) and the `bot` and `applications.commands`
scopes. Already added the bot before these were needed? Open the link again
to grant the new permissions. Add `?guild=` and a server ID to preselect that server.

To make Discord's own **Add App** button (on the bot's profile and in the App
Directory) use it too, open your app in the Developer Portal, then **Installation**:

1. Under **Installation Contexts**, keep **Guild Install** ticked and untick
   **User Install** (fixerupper works in servers, not on people's own accounts).
2. Under **Install Link**, choose **Custom URL** and enter `PUBLIC_URL/invite`,
   for example `https://fixerupper.example.com/invite`.
3. Save.

With the dashboard on, the link also logs the person in: after adding the bot
they land on the dashboard with the new server listed. If they press Cancel on
Discord, nothing changes. `/about` shows the link too, when `PUBLIC_URL` is set.


```
/world create name:Eldoria channel:the-docks description:A misty port city
   -> a new "Eldoria" category with #the-docks; open the private link and save your key
/character create name:Mira avatar:https://example.com/mira.png   (in #the-docks)
...write in #the-docks: your messages are reposted as Mira...
// out of character: start a message with // or ((
/channel add name:market
/character use name:Vex          (switch character; follows you to #market too)
/backup create world:Eldoria
```

Already have a roleplay going in a channel (for example with Tupperbox)? Drag
that channel into the world's category, run this in it, then pick who plays
each character it finds:

```
/channel import
```

## Layout

```
src/index.js            bot startup, command routing
src/proxy.js            reposts players' messages as their characters
src/worldChannels.js    worlds as categories: making, renaming, deleting channels
src/deploy-commands.js  registers slash commands with Discord
src/commands/           one file per slash command
src/db.js               SQLite tables and queries
src/crypto.js           encryption (X25519 + AES-256-GCM)
src/keys.js             per-world keys and one-time links
src/web/keyServer.js    the one-time link page, used when the dashboard is off
src/dashboard/          the web dashboard (Express): app.js routes, views.js pages
src/install.js          the "Add to server" link (/invite)
src/backup.js           MongoDB backup store
src/importer.js         reads channel history for /channel import
test/                   npm test
```

## Licence

fixerupper is free software under the [GNU Affero General Public License v3.0](LICENSE). If you run a changed version for other people, the AGPL asks you to share your changes too; `/about` links to the source.
