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
  character per world, which is what their messages get tagged with.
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
| `/session start world title` | Start recording this channel |
| `/session end` | Stop recording |
| `/session status` | What's running, and who you are playing |
| `/backup create world` | Encrypt and upload a world (Manage Server only) |
| `/backup list [world]` | Recent backups |
| `/backup restore id` | Paste the key in a private form; restores as a **new** world |
| `/about` | What the bot is, with a link to its source code |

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
shared with the dashboard), `src/web/keyServer.js` (the link page),
`src/backup.js` (MongoDB).
