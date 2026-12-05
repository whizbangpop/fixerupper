const { Client, GatewayIntentBits, Events, MessageFlags } = require('discord.js');
const config = require('./config');
const { openDatabase } = require('./db');
const { createBackupStore } = require('./backup');
const { createKeyServer } = require('./web/keyServer');
const { startDashboard } = require('./dashboard');
const keys = require('./keys');
const { createProxy } = require('./proxy');
const { syncChannel, forgetChannel } = require('./worldChannels');
const commands = require('./commands');

const repo = openDatabase(config.databasePath);

// Backups are optional: the bot runs without them until MONGODB_URI is set.
let backups = null;
if (process.env.MONGODB_URI) {
  backups = createBackupStore({ uri: process.env.MONGODB_URI, dbName: config.mongoDbName });
} else {
  console.warn('Backups disabled: set MONGODB_URI in .env to enable /backup.');
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    // Needed to read what players write so it can be reposted as their character.
    // Turn on "Message Content Intent" in the Developer Portal under Bot.
    GatewayIntentBits.MessageContent,
  ],
});

// The web server. If the dashboard is set up in .env it serves the whole dashboard,
// including the one-time key links. If not, a tiny server handles just the key links,
// so new worlds can still get their keys.
const webServer = startDashboard({ client, repo, backups, keys })
  ?? createKeyServer(repo).listen(Number(process.env.PORT || 3000), () => console.log(`Key links served on port ${process.env.PORT || 3000}`));

const byName = new Map(commands.map((c) => [c.data.name, c]));

client.once(Events.ClientReady, (c) => console.log(`fixerupper is online as ${c.user.tag}`));

client.on(Events.InteractionCreate, async (interaction) => {
  let command;
  let run;
  if (interaction.isAutocomplete()) {
    // Suggestions while someone is still typing a command option.
    command = byName.get(interaction.commandName);
    run = command?.autocomplete && (() => command.autocomplete(interaction, { repo }));
  } else if (interaction.isChatInputCommand()) {
    command = byName.get(interaction.commandName);
    run = command && (() => command.execute(interaction, { repo, backups }));
  } else if (interaction.isModalSubmit()) {
    // Pop-up forms are routed by the start of their custom ID, e.g. "backup-restore:".
    command = commands.find((c) => c.modalPrefix && interaction.customId.startsWith(c.modalPrefix));
    run = command && (() => command.handleModal(interaction, { repo, backups }));
  } else if (interaction.isMessageComponent()) {
    // Buttons and menus are routed the same way, e.g. "char-assign:".
    command = commands.find((c) => c.componentPrefix && interaction.customId.startsWith(c.componentPrefix));
    run = command && (() => command.handleComponent(interaction, { repo, backups }));
  }
  if (!run) return;
  try {
    await run();
  } catch (err) {
    console.error(err);
    if (interaction.isAutocomplete()) return;
    const reply = { content: 'Something went wrong running that command.', flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) await interaction.followUp(reply).catch(() => {});
    else await interaction.reply(reply).catch(() => {});
  }
});

// Repost players' messages as the character they're playing in that world.
const proxy = createProxy({ repo, botUserId: () => client.user.id });
client.on(Events.MessageCreate, (message) => {
  proxy.handleMessage(message).catch((err) => console.error('Proxy error:', err));
});

// Keep each world's channel list in step with changes made in Discord itself
// (e.g. someone drags a channel into or out of a world's category).
client.on(Events.ChannelCreate, (channel) => syncChannel(repo, channel));
client.on(Events.ChannelUpdate, (_old, channel) => syncChannel(repo, channel));
client.on(Events.ChannelDelete, (channel) => {
  forgetChannel(repo, channel);
  proxy.forgetWebhook(channel.id);
});

async function shutdown() {
  console.log('Shutting down...');
  webServer.close();
  await client.destroy();
  if (backups) await backups.close();
  repo.raw.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

client.login(config.required('DISCORD_TOKEN'));
