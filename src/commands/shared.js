// Helpers shared by the slash commands.
const { MessageFlags } = require('discord.js');
const { worldForChannel } = require('../worldChannels');

// The world a command is about: the "world" option if given, otherwise the world
// whose category the command was used in. Replies with an error and returns null if none.
async function resolveWorld(interaction, repo, optionName = 'world') {
  const name = interaction.options.getString(optionName);
  const world = name ? repo.getWorldByName(interaction.guildId, name) : worldForChannel(repo, interaction.channel);
  if (!world) {
    await interaction.reply({
      content: name ? 'No world by that name.' : 'Use this in one of a world\'s channels, or say which world.',
      flags: MessageFlags.Ephemeral,
    });
    return null;
  }
  return world;
}

// Suggestions for a "world" option as the user types.
function suggestWorlds(interaction, repo) {
  const typed = String(interaction.options.getFocused() ?? '').toLowerCase();
  return interaction.respond(repo.listWorlds(interaction.guildId)
    .filter((w) => w.name.toLowerCase().includes(typed)).slice(0, 25)
    .map((w) => ({ name: w.name, value: w.name })));
}

const worldOption = (description = 'World (leave out to use the world of this channel)') =>
  (o) => o.setName('world').setDescription(description).setAutocomplete(true);

module.exports = { resolveWorld, suggestWorlds, worldOption };
