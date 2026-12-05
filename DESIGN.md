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
| `/character create world name [bio]` | Make a character (first one becomes active) |
| `/character use world name` | Switch which of your characters you play |
| `/character list world` | Everyone's characters in a world |
| `/session start world title` | Start recording this channel |
| `/session end` | Stop recording |
| `/session status` | What's running, and who you are playing |
| `/backup create world` | Encrypt and upload a world (Manage Server only) |
| `/backup list [world]` | Recent backups |
| `/backup restore id [name]` | Restore as a **new** world, never overwriting |
| `/about` | What the bot is, with a link to its source code |

## Encrypted backups

1. Export everything belonging to a world to JSON.
2. Compress it (gzip).
3. Encrypt it on the bot's machine with **AES-256-GCM**, using the 32-byte
   `BACKUP_KEY` from `.env` and a fresh random IV per backup. GCM also detects
   any tampering.
4. Store one document per backup in the MongoDB `backups` collection.

MongoDB only ever sees ciphertext plus a little plain metadata needed to list
backups: server ID, world name, who made it, when, and counts. The ciphertext
is bound to its server ID, so a backup can't be restored into another server.

**If `BACKUP_KEY` is lost, backups cannot be recovered.** Keep a copy in a
password manager.
