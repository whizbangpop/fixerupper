const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { issueWorldKey } = require('../keys');

// The private message that hands a world's key to its creator.
function keyMessage(world, key) {
  return `🔑 **Your encryption key for ${world.name}**\n`
    + `Backups of this world are locked with a key that only you will hold. Open this link to get it. `
    + `It works **once** and expires in ${key.expiresInHours} hours:\n${key.url}\n\n`
    + `Save the key somewhere safe, such as a password manager. fixerupper does not keep a copy, `
    + `so without it nobody can restore this world's backups. (Key ID: \`${key.keyId}\`)`;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('world')
    .setDescription('Create and browse roleplay worlds')
    .setDMPermission(false)
    .addSubcommand((s) =>
      s.setName('create').setDescription('Create a new world')
        .addStringOption((o) => o.setName('name').setDescription('World name').setRequired(true).setMaxLength(64))
        .addStringOption((o) => o.setName('description').setDescription('A short description').setMaxLength(1000)))
    .addSubcommand((s) =>
      s.setName('newkey').setDescription('Make a new encryption key for a world you created')
        .addStringOption((o) => o.setName('name').setDescription('World name').setRequired(true)))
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
      const key = issueWorldKey(repo, world.id, interaction.user.id);
      await interaction.reply(`🌍 Created world **${world.name}**.`);
      return interaction.followUp({ content: keyMessage(world, key), flags: MessageFlags.Ephemeral });
    }

    if (sub === 'newkey') {
      const world = repo.getWorldByName(guildId, interaction.options.getString('name'));
      if (!world) return interaction.reply({ content: 'No world by that name.', flags: MessageFlags.Ephemeral });
      if (world.created_by !== interaction.user.id) {
        return interaction.reply({ content: 'Only the person who created this world can change its key.', flags: MessageFlags.Ephemeral });
      }
      const key = issueWorldKey(repo, world.id, interaction.user.id);
      return interaction.reply({
        content: `${keyMessage(world, key)}\n\n⚠️ New backups will use this new key. Older backups still need the old key.`,
        flags: MessageFlags.Ephemeral,
      });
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
