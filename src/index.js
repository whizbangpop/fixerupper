const { Client, GatewayIntentBits, Events, MessageFlags } = require('discord.js');
const config = require('./config');
const { openDatabase } = require('./db');
const { createBackupStore } = require('./backup');
const { parseKey } = require('./crypto');
const commands = require('./commands');

const repo = openDatabase(config.databasePath);

// Backups are optional: the bot runs without them until MONGODB_URI and BACKUP_KEY are set.
let backups = null;
if (process.env.MONGODB_URI && process.env.BACKUP_KEY) {
  backups = createBackupStore({
    uri: process.env.MONGODB_URI,
    dbName: config.mongoDbName,
    key: parseKey(process.env.BACKUP_KEY),
  });
} else {
  console.warn('Backups disabled: set MONGODB_URI and BACKUP_KEY in .env to enable /backup.');
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    // Needed to read message text for the session log. Turn on
    // "Message Content Intent" in the Developer Portal under Bot.
    GatewayIntentBits.MessageContent,
  ],
});

const byName = new Map(commands.map((c) => [c.data.name, c]));

client.once(Events.ClientReady, (c) => console.log(`fixerupper is online as ${c.user.tag}`));

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  const command = byName.get(interaction.commandName);
  if (!command) return;
  try {
    await command.execute(interaction, { repo, backups });
  } catch (err) {
    console.error(err);
    const reply = { content: 'Something went wrong running that command.', flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) await interaction.followUp(reply).catch(() => {});
    else await interaction.reply(reply).catch(() => {});
  }
});

// Record every non-bot message posted in a channel with an active session.
client.on(Events.MessageCreate, (message) => {
  if (message.author.bot || !message.guildId || !message.content) return;
  const session = repo.getActiveSession(message.channelId);
  if (!session) return;
  const character = repo.getActiveCharacter(session.world_id, message.author.id);
  repo.logMessage({
    sessionId: session.id,
    discordMessageId: message.id,
    authorId: message.author.id,
    characterId: character?.id ?? null,
    content: message.content,
  });
});

async function shutdown() {
  console.log('Shutting down...');
  await client.destroy();
  if (backups) await backups.close();
  repo.raw.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

client.login(config.required('DISCORD_TOKEN'));
