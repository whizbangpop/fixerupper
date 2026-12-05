// Registers the slash commands with Discord. Run with `npm run deploy`
// whenever you add or change a command's name, options or description.
const { REST, Routes } = require('discord.js');
const { required } = require('./config');
const commands = require('./commands');

(async () => {
  const token = required('DISCORD_TOKEN');
  const clientId = required('DISCORD_CLIENT_ID');
  const guildId = process.env.DISCORD_GUILD_ID;
  const rest = new REST().setToken(token);
  const body = commands.map((c) => c.data.toJSON());

  // Guild commands appear instantly (good for testing); global ones can take up to an hour.
  const route = guildId ? Routes.applicationGuildCommands(clientId, guildId) : Routes.applicationCommands(clientId);
  await rest.put(route, { body });
  console.log(`Registered ${body.length} commands ${guildId ? `in server ${guildId}` : 'globally'}.`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
