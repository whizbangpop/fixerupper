# fixerupper: design

Kept deliberately simple: this is for any kind of text roleplay, not a tabletop
game, so there are no dice, stats or turn order. Just worlds, characters,
sessions and a log of what was written.

## Data model (local SQLite file)

```
World  (one per setting, per Discord server)
 ├── Character  (owned by a player; name + bio)
 └── Session    (one run of play in one channel; active or ended)
      └── Message  (author, character they were playing, text, time)
```

- **World**: name (unique per server, case-insensitive), description.
- **Character**: belongs to a world and a player. Each player has one *active*
  character per world, which is what their messages get tagged with. Imported
  characters are held by the importer until handed over (`needs_owner`).
- **Session**: tied to a channel. Only one active session per channel, but a
  world can have many sessions over time, in different channels.
- **Message**: every non-bot message in a channel with an active session.

Why SQLite for live data: it is a single file, needs no server, and is fast.
MongoDB is only used for backups, so the bot keeps working if the remote
database is down.

## Slash commands

| Command | What it does |
|---|---|
| `/world create name [description]` | Make a world |
| `/world list` | List worlds in the server |
| `/world info name` | Characters and recent sessions |
| `/world newkey name` | New encryption key for a world you created |
| `/character create world name [bio]` | Make a character (first one becomes active) |
| `/character use world name` | Switch which of your characters you play |
| `/character list world` | Everyone's characters in a world |
| `/character assign world [name] [player]` | Hand a character to the player who plays it; leave out name or player to pick from menus |
| `/session start world title` | Start recording this channel |
| `/session end` | Stop recording |
| `/session status` | What's running, and who you are playing |
| `/session import world title [from] [limit]` | Import a roleplay already written in this channel (world creator or Manage Server) |
| `/backup create world` | Encrypt and upload a world (Manage Server only) |
| `/backup list [world]` | Recent backups |
| `/backup restore id` | Paste the key in a private form; restores as a **new** world |
| `/about` | What the bot is, with a link to its source code |

## Importing an existing roleplay

`/session import` reads the channel's past messages (the whole channel, or from
a message link given in `from`; at most `limit`, default 5,000, counting back
from the newest) and saves them as one **ended** session, so the channel is
still free for `/session start`.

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
keeps the same key. The ciphertext is tied to the key, not the server, so a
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
