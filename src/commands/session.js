const { SlashCommandBuilder, MessageFlags } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('session')
    .setDescription('Start or end a roleplay session in this channel')
    .setDMPermission(false)
    .addSubcommand((s) =>
      s.setName('start').setDescription('Start a session here; messages will be recorded')
        .addStringOption((o) => o.setName('world').setDescription('World name').setRequired(true))
        .addStringOption((o) => o.setName('title').setDescription('Session title').setRequired(true).setMaxLength(100)))
    .addSubcommand((s) => s.setName('end').setDescription('End the session in this channel'))
    .addSubcommand((s) => s.setName('status').setDescription('Show the session running in this channel')),

  async execute(interaction, { repo }) {
    const sub = interaction.options.getSubcommand();
    const active = repo.getActiveSession(interaction.channelId);

    if (sub === 'start') {
      if (active) {
        return interaction.reply({ content: `A session (**${active.title}**) is already running here. End it first.`, flags: MessageFlags.Ephemeral });
      }
      const world = repo.getWorldByName(interaction.guildId, interaction.options.getString('world'));
      if (!world) return interaction.reply({ content: 'No world by that name.', flags: MessageFlags.Ephemeral });
      const session = repo.startSession({
        worldId: world.id, channelId: interaction.channelId,
        title: interaction.options.getString('title'), startedBy: interaction.user.id,
      });
      return interaction.reply(`🎬 Session **${session.title}** has begun in **${world.name}**. Messages here are now being recorded.`);
    }

    if (!active) return interaction.reply({ content: 'No session is running in this channel.', flags: MessageFlags.Ephemeral });
    const world = repo.getWorldById(active.world_id);

    if (sub === 'end') {
      repo.endSession(active.id);
      return interaction.reply(`🏁 Session **${active.title}** in **${world.name}** has ended.`);
    }

    if (sub === 'status') {
      const me = repo.getActiveCharacter(world.id, interaction.user.id);
      return interaction.reply({
        content: `Session **${active.title}** in **${world.name}**, started <t:${Math.floor(Date.parse(active.started_at + 'Z') / 1000)}:R>.\n`
          + `You are playing: ${me ? `**${me.name}**` : '_nobody yet; use `/character create`_'}`,
        flags: MessageFlags.Ephemeral,
      });
    }
  },
};
