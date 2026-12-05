const {
  SlashCommandBuilder, PermissionFlagsBits, MessageFlags,
  ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder,
} = require('discord.js');

const { restoreWorld } = require('../worldChannels');

const MODAL_PREFIX = 'backup-restore:';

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
        .addStringOption((o) => o.setName('id').setDescription('Backup ID from /backup list').setRequired(true))),

  modalPrefix: MODAL_PREFIX,

  async execute(interaction, { repo, backups }) {
    if (!backups) {
      return interaction.reply({ content: 'Backups are not set up. Add MONGODB_URI to .env.', flags: MessageFlags.Ephemeral });
    }
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;

    // Restore asks for the private key in a pop-up form, which only the person using it can see.
    // (Slash command options are visible to others in the channel, so a key must never go there.)
    if (sub === 'restore') {
      const id = interaction.options.getString('id').trim();
      const modal = new ModalBuilder().setCustomId(MODAL_PREFIX + id).setTitle('Restore a backup').addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder()
          .setCustomId('key').setLabel('Encryption key (starts with fxu1_)')
          .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(200)),
        new ActionRowBuilder().addComponents(new TextInputBuilder()
          .setCustomId('name').setLabel('Name for the restored world (optional)')
          .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(64)),
      );
      return interaction.showModal(modal);
    }
    // Talking to a remote database can take more than Discord's 3-second reply window.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      if (sub === 'create') {
        const world = repo.getWorldByName(guildId, interaction.options.getString('world'));
        if (!world) return interaction.editReply('No world by that name.');
        const b = await backups.create(repo, world, interaction.user.id);
        return interaction.editReply(
          `🔒 Backed up **${world.name}** (${b.counts.characters} characters, ${b.counts.channels ?? b.counts.sessions ?? 0} channels, ${b.counts.messages} messages).\nBackup ID: \`${b.id}\``,
        );
      }

      if (sub === 'list') {
        const list = await backups.list(guildId, interaction.options.getString('world') ?? undefined);
        if (!list.length) return interaction.editReply('No backups yet.');
        return interaction.editReply(list.map((b) =>
          `\`${b._id}\` **${b.worldName}**, <t:${Math.floor(b.createdAt.getTime() / 1000)}:f>, ${b.counts.messages} messages`).join('\n'));
      }
    } catch (err) {
      console.error(err);
      return interaction.editReply(`Backup failed: ${err.message}`);
    }
  },

  // Called when the restore pop-up form is submitted.
  async handleModal(interaction, { repo, backups }) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId;
    try {
      if (!backups) return interaction.editReply('Backups are not set up.');
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        return interaction.editReply('You need the Manage Server permission to restore backups.');
      }
      const backupId = interaction.customId.slice(MODAL_PREFIX.length);
      const { doc, snapshot } = await backups.load(guildId, backupId, interaction.fields.getTextInputValue('key'));
      const date = doc.createdAt.toISOString().slice(0, 10);
      const name = interaction.fields.getTextInputValue('name').trim() || `${doc.worldName} (restored ${date})`;
      if (repo.getWorldByName(guildId, name)) return interaction.editReply(`A world called **${name}** already exists. Try again with another name.`);
      const { world, rebuilt } = await restoreWorld(interaction.guild, repo, snapshot, { name, restoredBy: interaction.user.id });
      if (!rebuilt) {
        return interaction.editReply(`♻️ Restored **${world.name}**, but I couldn't create its category and channels. `
          + 'Give me the **Manage Channels** permission; the story and characters are saved.');
      }
      return interaction.editReply(`♻️ Restored as new world **${world.name}**. It keeps the same encryption key.`);
    } catch (err) {
      console.error(err);
      return interaction.editReply(`Restore failed: ${err.message}`);
    }
  },
};
