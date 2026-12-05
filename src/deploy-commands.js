// Registers the slash commands with Discord. Run `npm run deploy` whenever you add
// or change a command's name, options or description.
//
// Discord keeps two separate lists of commands for a bot:
//   - global: shows in every server, but changes can take a while to appear
//   - server ("guild"): shows in one server only, and updates instantly
// If the same command is in both lists, it shows up TWICE in that server.
// So this script only ever uses one list and empties the other:
//   - DISCORD_GUILD_ID set   -> register in that server, clear the global list
//   - DISCORD_GUILD_ID empty -> register globally, clear nothing else
//     (pass --guild <id> with --clear to empty an old server list; see below)
//
// `npm run commands:clear` removes the bot's commands from both lists
// (the server list only if DISCORD_GUILD_ID is set).
const { REST, Routes } = require('discord.js');
const { required } = require('./config');

async function deployCommands(rest, { clientId, guildId, body }) {
  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
    await rest.put(Routes.applicationCommands(clientId), { body: [] });
    return `Registered ${body.length} commands in server ${guildId} and cleared the global list.`;
  }
  await rest.put(Routes.applicationCommands(clientId), { body });
  return `Registered ${body.length} commands globally (can take a little while to show up).\n`
    + 'If a server still shows each command twice, run: npm run commands:clear -- --guild <server id>';
}

async function clearCommands(rest, { clientId, guildId }) {
  await rest.put(Routes.applicationCommands(clientId), { body: [] });
  if (guildId) await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: [] });
  return `Cleared global commands${guildId ? ` and commands in server ${guildId}` : ''}. Run npm run deploy to add them back.`;
}

function argValue(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2);
    const clientId = required('DISCORD_CLIENT_ID');
    const guildId = argValue(args, '--guild') || process.env.DISCORD_GUILD_ID || undefined;
    const rest = new REST().setToken(required('DISCORD_TOKEN'));
    if (args.includes('--clear')) {
      console.log(await clearCommands(rest, { clientId, guildId }));
    } else {
      const body = require('./commands').map((c) => c.data.toJSON());
      console.log(await deployCommands(rest, { clientId, guildId, body }));
    }
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { deployCommands, clearCommands };
