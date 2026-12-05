const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('backup')
    .setDescription('Encrypted backups of a world to the remote database')
    .setDMPermission(false)
    // Only members with "Manage Server" see this command by default.
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) =>
      s.setName('create').setDescription('Back up a world now')
        .addStringOption((o) => o.setName('world').setDescription('World name').setRequired(true)))
    .addSubcommand((s) =>
      s.setName('list').setDescription('List recent backups')
        .addStringOption((o) => o.setName('world').setDescription('Only this world')))
    .addSubcommand((s) =>
      s.setName('restore').setDescription('Restore a backup as a new world (never overwrites)')
        .addStringOption((o) => o.setName('id').setDescription('Backup ID from /backup list').setRequired(true))
        .addStringOption((o) => o.setName('name').setDescription('Name for the restored world'))),

  async execute(interaction, { repo, backups }) {
    if (!backups) {
      return interaction.reply({ content: 'Backups are not set up. Add MONGODB_URI and BACKUP_KEY to .env.', flags: MessageFlags.Ephemeral });
    }
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;
    // Talking to a remote database can take more than Discord's 3-second reply window.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      if (sub === 'create') {
        const world = repo.getWorldByName(guildId, interaction.options.getString('world'));
        if (!world) return interaction.editReply('No world by that name.');
        const b = await backups.create(repo, world, interaction.user.id);
        return interaction.editReply(
          `🔒 Backed up **${world.name}** (${b.counts.characters} characters, ${b.counts.sessions} sessions, ${b.counts.messages} messages).\nBackup ID: \`${b.id}\``,
        );
      }

      if (sub === 'list') {
        const list = await backups.list(guildId, interaction.options.getString('world') ?? undefined);
        if (!list.length) return interaction.editReply('No backups yet.');
        return interaction.editReply(list.map((b) =>
          `\`${b._id}\` **${b.worldName}**, <t:${Math.floor(b.createdAt.getTime() / 1000)}:f>, ${b.counts.messages} messages`).join('\n'));
      }

      if (sub === 'restore') {
        const { doc, snapshot } = await backups.load(guildId, interaction.options.getString('id'));
        const date = doc.createdAt.toISOString().slice(0, 10);
        const name = interaction.options.getString('name') ?? `${doc.worldName} (restored ${date})`;
        if (repo.getWorldByName(guildId, name)) return interaction.editReply(`A world called **${name}** already exists. Pick another name.`);
        const world = repo.importWorld(snapshot, { guildId, name, restoredBy: interaction.user.id });
        return interaction.editReply(`♻️ Restored as new world **${world.name}**.`);
      }
    } catch (err) {
      console.error(err);
      return interaction.editReply(`Backup failed: ${err.message}`);
    }
  },
};
