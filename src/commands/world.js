const { SlashCommandBuilder, MessageFlags } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('world')
    .setDescription('Create and browse roleplay worlds')
    .setDMPermission(false)
    .addSubcommand((s) =>
      s.setName('create').setDescription('Create a new world')
        .addStringOption((o) => o.setName('name').setDescription('World name').setRequired(true).setMaxLength(64))
        .addStringOption((o) => o.setName('description').setDescription('A short description').setMaxLength(1000)))
    .addSubcommand((s) => s.setName('list').setDescription('List the worlds in this server'))
    .addSubcommand((s) =>
      s.setName('info').setDescription('Show a world, its characters and sessions')
        .addStringOption((o) => o.setName('name').setDescription('World name').setRequired(true))),

  async execute(interaction, { repo }) {
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;

    if (sub === 'create') {
      const name = interaction.options.getString('name').trim();
      if (repo.getWorldByName(guildId, name)) {
        return interaction.reply({ content: `A world called **${name}** already exists.`, flags: MessageFlags.Ephemeral });
      }
      const world = repo.createWorld({
        guildId, name, description: interaction.options.getString('description') ?? '', createdBy: interaction.user.id,
      });
      return interaction.reply(`🌍 Created world **${world.name}**.`);
    }

    if (sub === 'list') {
      const worlds = repo.listWorlds(guildId);
      if (!worlds.length) return interaction.reply('No worlds yet. Make one with `/world create`.');
      return interaction.reply(worlds.map((w) => `• **${w.name}**${w.description ? ` — ${w.description}` : ''}`).join('\n'));
    }

    if (sub === 'info') {
      const world = repo.getWorldByName(guildId, interaction.options.getString('name'));
      if (!world) return interaction.reply({ content: 'No world by that name.', flags: MessageFlags.Ephemeral });
      const chars = repo.listCharacters(world.id);
      const sessions = repo.listSessions(world.id).slice(0, 5);
      const lines = [
        `🌍 **${world.name}**`,
        world.description || '_No description._',
        '',
        `**Characters (${chars.length}):** ${chars.map((c) => c.name).join(', ') || 'none'}`,
        '**Recent sessions:**',
        ...(sessions.length
          ? sessions.map((s) => `• ${s.title} in <#${s.channel_id}> (${s.status}, ${s.message_count} messages)`)
          : ['none']),
      ];
      return interaction.reply(lines.join('\n'));
    }
  },
};
