const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const worldOption = (o) => o.setName('world').setDescription('World name').setRequired(true);

module.exports = {
  data: new SlashCommandBuilder()
    .setName('character')
    .setDescription('Create and pick the characters you play')
    .setDMPermission(false)
    .addSubcommand((s) =>
      s.setName('create').setDescription('Create a character in a world')
        .addStringOption(worldOption)
        .addStringOption((o) => o.setName('name').setDescription('Character name').setRequired(true).setMaxLength(64))
        .addStringOption((o) => o.setName('bio').setDescription('Who they are').setMaxLength(1000)))
    .addSubcommand((s) =>
      s.setName('use').setDescription('Speak as this character in that world\'s sessions')
        .addStringOption(worldOption)
        .addStringOption((o) => o.setName('name').setDescription('Character name').setRequired(true)))
    .addSubcommand((s) =>
      s.setName('list').setDescription('List characters in a world').addStringOption(worldOption)),

  async execute(interaction, { repo }) {
    const sub = interaction.options.getSubcommand();
    const world = repo.getWorldByName(interaction.guildId, interaction.options.getString('world'));
    if (!world) return interaction.reply({ content: 'No world by that name.', flags: MessageFlags.Ephemeral });

    if (sub === 'create') {
      const name = interaction.options.getString('name').trim();
      if (repo.getCharacterByName(world.id, name)) {
        return interaction.reply({ content: `**${name}** already exists in ${world.name}.`, flags: MessageFlags.Ephemeral });
      }
      const character = repo.createCharacter({
        worldId: world.id, ownerId: interaction.user.id, name, bio: interaction.options.getString('bio') ?? '',
      });
      // Your first character in a world becomes your active one automatically.
      if (!repo.getActiveCharacter(world.id, interaction.user.id)) {
        repo.setActiveCharacter(world.id, interaction.user.id, character.id);
      }
      return interaction.reply(`🧑 **${character.name}** has entered **${world.name}**.`);
    }

    if (sub === 'use') {
      const character = repo.getCharacterByName(world.id, interaction.options.getString('name'));
      if (!character) return interaction.reply({ content: 'No character by that name here.', flags: MessageFlags.Ephemeral });
      if (character.owner_id !== interaction.user.id) {
        return interaction.reply({ content: 'That character belongs to someone else.', flags: MessageFlags.Ephemeral });
      }
      repo.setActiveCharacter(world.id, interaction.user.id, character.id);
      return interaction.reply({ content: `You are now playing **${character.name}** in ${world.name}.`, flags: MessageFlags.Ephemeral });
    }

    if (sub === 'list') {
      const chars = repo.listCharacters(world.id);
      if (!chars.length) return interaction.reply(`No characters in **${world.name}** yet.`);
      return interaction.reply(chars.map((c) => `• **${c.name}** (<@${c.owner_id}>)${c.bio ? ` — ${c.bio}` : ''}`).join('\n'));
    }
  },
};
