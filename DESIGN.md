# fixerupper: design

Kept deliberately simple: this is for any kind of text roleplay, not a tabletop
game, so there are no dice, stats or turn order. Just worlds, their channels,
characters, and a log of what was written.

## How a world works in Discord

- **A world is a category.** `/world create` makes a category with the world's
  name and a first channel inside it, named by whoever creates it.
- **Every text channel in that category belongs to the world.** Add, rename and
  delete them with `/channel` or the dashboard. Channels dragged into or out of
  the category in Discord itself join or leave the world automatically.
- **Players speak as characters.** `/character use` picks who you're playing.
  From then on, anything you write in any of that world's channels is deleted
  and reposted under the character's name and picture (through a webhook, the
  same way Tupperbox and PluralKit work). Your character follows you between
  that world's channels, but not into another world: each world remembers its
  own choice.
- **Out of character:** start a message with `//` or `((` and it's left alone.
  `/character off` goes back to writing as yourself.
- **The log:** every reposted message is saved with its channel and character.
  That log is what backups contain. Out-of-character messages, and messages
  from people not playing a character, are not saved.

## Data model (local SQLite file)

```
World  (one per setting, per Discord server; linked to its category)
 ├── Channel    (a text channel in the world's category)
 ├── Character  (owned by a player; name, bio, picture)
 └── Message    (channel, author, character, text, time)
```

- **World**: name (unique per server, case-insensitive), description, category.
- **Channel**: Discord is the source of truth. The saved copy lets the
  dashboard list channels and lets a restore rebuild them by name.
- **Character**: belongs to a world and a player. Each player has at most one
  *active* character per world. Imported characters are held by the importer
  until handed over (`needs_owner`).
- **Message**: what was posted as a character, or imported from history.

Databases from the earlier "sessions" version are upgraded on start: their
messages are kept and moved to their world and channel.

Why SQLite for live data: it is a single file, needs no server, and is fast.
MongoDB is only used for backups, so the bot keeps working if the remote
database is down.

## Slash commands

Commands that take an optional `world` use the world of the channel they're
run in when it's left out.

| Command | What it does |
|---|---|
| `/world create name channel [description]` | Make a world: a category plus its first channel (needs Manage Channels) |
| `/world list` | List worlds in the server |
| `/world info name` | Channels, characters, and who you're playing |
| `/world newkey name` | New encryption key for a world you created |
| `/world delete name` | Delete a world, after confirm buttons (creator or Manage Server) |
| `/channel add name [world]` | Add a channel to a world |
| `/channel rename name [channel]` | Rename a world channel (default: this one) |
| `/channel delete [channel]` | Delete a world channel, after a confirm button. Its story stays in the log |
| `/channel import [from] [limit]` | Save a roleplay already written in this channel to the world's log |
| `/character use name [world]` | Switch to one of your characters (suggests yours as you type) |
| `/character off [world]` | Write as yourself again |
| `/character create name [bio] [avatar] [world]` | Make a character (your first becomes active) |
| `/character edit name [bio] [avatar] [world]` | Change a bio or picture |
| `/character list [world]` | Everyone's characters in a world |
| `/character assign [name] [player] [world]` | Hand a character to the player who plays it |
| `/backup create world` | Encrypt and upload a world (Manage Server only) |
| `/backup list [world]` | Recent backups |
| `/backup restore id` | Paste the key in a private form; restores as a **new** world with a new category and channels |
| `/about` | What the bot is, with a link to its source code |

Channel changes are for the world's creator or anyone with Manage Channels.

## Deleting a world

`/world delete` (or the dashboard, where you type the world's name to confirm)
is for the world's creator or anyone with Manage Server. It always shows what
will go and offers two choices:

- **Delete world and channels**: deletes the category and every channel in it
  from Discord, then the world.
- **Delete world, keep channels**: leaves the category and channels in Discord
  as ordinary channels, and only fixerupper forgets the world.

Either way fixerupper forgets the world's characters, saved log and any unused
key link. **Backups in MongoDB are kept**, so the world can still be restored
later with its key; the confirmation warns when a world has never been backed
up. If Discord refuses to delete a channel partway, the world isn't removed
from fixerupper, so it can be tried again.

## Permissions the bot needs

View Channels, Send Messages, Read Message History, **Manage Channels**
(categories and channels), **Manage Webhooks** (posting as characters),
**Manage Messages** (removing the original message) and Attach Files. The
install link asks for exactly these. A server that added the bot earlier
needs to grant the new ones, or re-add the bot with the new link.

## Importing an existing roleplay

Drag the old channel into the world's category, then run `/channel import` in
it. It reads the channel's past messages (the whole channel, or from a message
link given in `from`; at most `limit`, default 5,000, counting back from the
newest) and saves them to the world's log.

- **Characters come from proxy bots.** Tupperbox, PluralKit and similar bots
  repost what a player types through a webhook, showing the character's name
  and picture. That per-message name (the "bot name" on the message) is the
  character. The webhook's own name, set in channel settings, is shared by
  every character, so it is ignored.
- A name that matches an existing character in the world (ignoring case) is
  tagged as that character. Other names become new characters.
- Ordinary messages from people are kept but untagged (they may be out of
  character). Bot messages, slash-command replies and system messages are
  skipped. Attachments are kept as links.
- Importing again is safe: messages already in the world are skipped.

**Who owns imported characters.** Every character needs an owner, so new ones
go to the person who ran the import, marked "waiting for a player". They
aren't made the importer's active character. Right after the import, the bot
privately asks the importer who plays each one (pick a character, then a
player). `/character assign` does the same later, or in one go with `name` and
`player`. The holder or anyone with Manage Server can hand a character over.
The new owner starts playing it if they had no character in that world yet.

## Encryption keys (one per world)

Every world has its own key, and only the world's creator holds it.

1. On `/world create`, the bot makes an **X25519 key pair** for the world. It
   keeps the **public** half, which can lock backups but not unlock them.
2. The **private** half (a string starting `fxu1_`) goes to the creator once,
   via a **one-time link** shown only to them. The link works once and expires
   after 24 hours. Opening it shows a "Reveal my key" button, so the preview
   Discord makes of the link doesn't use it up.
3. Until it's opened, the pending key is stored encrypted with a key derived
   from the link's token, and only a hash of the token is saved. A copy of the
   database alone can't reveal any key.
4. After that, fixerupper has no copy. **If the creator loses the key, that
   world's backups can't be restored.** `/world newkey` makes a fresh key for
   future backups; older backups still need the old one.

## Encrypted backups

1. Export everything belonging to a world to JSON and gzip it.
2. Encrypt it on the bot's machine for the world's public key: a throwaway key
   pair plus Diffie-Hellman gives a one-off **AES-256-GCM** key (GCM also
   detects tampering).
3. Store one document per backup in the MongoDB `backups` collection.

MongoDB only ever sees ciphertext plus a little plain metadata needed to list
backups: server ID, world name, key ID, who made it, when, and counts.

To restore, `/backup restore` opens a pop-up form where the key is pasted.
Only the person using it sees the form (slash command options are visible to
others, so keys never go there). A restore always creates a new world, which
keeps the same key, and gets a fresh category with channels named as before. The ciphertext is tied to the key, not the server, so a
backup can be restored into a different server.

Code: `src/crypto.js` (the maths), `src/keys.js` (keys and one-time links,
shared with the dashboard), `src/web/keyServer.js` (the link page when the dashboard is off),
`src/backup.js` (MongoDB).

## Web dashboard

An Express app in `src/dashboard/`, running in the same Node process as the
bot, so it reads the same SQLite file and uses the same backup store. It is
off unless `PUBLIC_URL`, `DISCORD_CLIENT_SECRET` and `SESSION_SECRET` are set;
then it takes over `PORT` from the small key-link server.

- **Login**: Discord OAuth2 with the `identify` and `guilds` scopes. We keep
  the user's ID and name, plus the IDs of servers they share with the bot, in a
  signed cookie (`SESSION_SECRET`). The Discord access token is used once at
  login and then thrown away. Server membership refreshes at each login.
- **Who sees what**: a world is visible if you're in its server. You can edit
  only your own characters. Backing up needs the world's creator or Manage
  Server (checked live through the bot). Restoring needs Manage Server in the
  *target* server plus the world's private key; having the key is the proof,
  so the backup is looked up by ID from any server (`backups.loadById`).
- **Key links**: `GET /key/:token` never uses the link up (Discord previews
  links); the "Reveal key" `POST` does. The dashboard also requires you to be
  logged in as the person the link was sent to. The creator can make a new key
  from the world page, the same as `/world newkey`.
- **Safety**: every form has a CSRF token, all user text is HTML-escaped, and
  pages send a strict Content-Security-Policy with no scripts at all.

## Install link

`src/install.js` builds the "add to server" link: scopes `bot` and
`applications.commands`, permissions View Channels + Send Messages + Read
Message History, `integration_type=0` (server install only). The web server
answers `GET /invite` by redirecting there, so the Developer Portal's Custom URL
install link, `/about` and the dashboard all share one link.

- Dashboard off: `/invite` goes straight to Discord, with no redirect back.
- Dashboard on: the link also asks for `identify guilds`, with
  `response_type=code` and the usual `/auth/callback` redirect and `state`.
  Discord adds the bot, then returns a code plus `guild_id`, so the callback
  logs the person in like a normal login. The new server is kept in their
  session even if the bot hasn't seen it join yet. `?error=access_denied`
  (Cancel) with a matching state shows a friendly message instead of an error.
