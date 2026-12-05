const {
  SlashCommandBuilder, MessageFlags, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const { issueWorldKey } = require('../keys');
const { createWorldInDiscord, canDeleteWorld, deleteWorld } = require('../worldChannels');

const COMPONENT_PREFIX = 'world-delete:';
const { suggestWorlds } = require('./shared');

// The private message that hands a world's key to its creator.
function keyMessage(world, key) {
  return `🔑 **Your encryption key for ${world.name}**\n`
    + `Backups of this world are locked with a key that only you will hold. Open this link to get it. `
    + `It works **once** and expires in ${key.expiresInHours} hours:\n${key.url}\n\n`
    + `Save the key somewhere safe, such as a password manager. fixerupper does not keep a copy, `
    + `so without it nobody can restore this world's backups. (Key ID: \`${key.keyId}\`)`;
}

const nameOption = (o) => o.setName('name').setDescription('World name').setRequired(true).setAutocomplete(true);

module.exports = {
  data: new SlashCommandBuilder()
    .setName('world')
    .setDescription('Create and browse roleplay worlds')
    .setDMPermission(false)
    .addSubcommand((s) =>
      s.setName('create').setDescription('Create a world: a new category with its first channel')
        .addStringOption((o) => o.setName('name').setDescription('World name (also the category name)').setRequired(true).setMaxLength(64))
        .addStringOption((o) => o.setName('channel').setDescription('Name of the first channel').setRequired(true).setMaxLength(100))
        .addStringOption((o) => o.setName('description').setDescription('A short description').setMaxLength(1000)))
    .addSubcommand((s) =>
      s.setName('newkey').setDescription('Make a new encryption key for a world you created').addStringOption(nameOption))
    .addSubcommand((s) => s.setName('list').setDescription('List the worlds in this server'))
    .addSubcommand((s) =>
      s.setName('info').setDescription('Show a world, its channels and characters').addStringOption(nameOption))
    .addSubcommand((s) =>
      s.setName('delete').setDescription('Delete a world (asks first; backups are kept)').addStringOption(nameOption)),

  autocomplete: suggestWorlds,
  componentPrefix: COMPONENT_PREFIX,

  async execute(interaction, { repo, backups }) {
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;

    if (sub === 'create') {
      // Making categories and channels changes the server's layout, so it needs Manage Channels.
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
        return interaction.reply({ content: 'You need the **Manage Channels** permission to create a world.', flags: MessageFlags.Ephemeral });
      }
      const name = interaction.options.getString('name').trim();
      if (repo.getWorldByName(guildId, name)) {
        return interaction.reply({ content: `A world called **${name}** already exists.`, flags: MessageFlags.Ephemeral });
      }
      await interaction.deferReply();
      const world = repo.createWorld({
        guildId, name, description: interaction.options.getString('description') ?? '', createdBy: interaction.user.id,
      });
      let channel;
      try {
        ({ channel } = await createWorldInDiscord(interaction.guild, repo, world, interaction.options.getString('channel')));
      } catch (err) {
        console.error('Could not create world category:', err);
        repo.raw.prepare('DELETE FROM worlds WHERE id = ?').run(world.id);
        return interaction.editReply('I couldn\'t create the category and channel. Check that I have the **Manage Channels** permission.');
      }
      const key = issueWorldKey(repo, world.id, interaction.user.id);
      await interaction.editReply(`🌍 Created world **${world.name}** with ${channel}. `
        + 'Make a character with `/character create` and your messages there will be posted as them.');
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

    if (sub === 'delete') {
      const world = repo.getWorldByName(guildId, interaction.options.getString('name'));
      if (!world) return interaction.reply({ content: 'No world by that name.', flags: MessageFlags.Ephemeral });
      if (!canDeleteWorld(world, interaction.user.id, interaction.memberPermissions)) {
        return interaction.reply({ content: 'Only the world\'s creator, or someone with Manage Server, can delete it.', flags: MessageFlags.Ephemeral });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      let lastBackup = null;
      if (backups) lastBackup = (await backups.list(guildId, world.name, 1).catch(() => []))[0] ?? null;
      const channels = repo.listWorldChannels(world.id);
      const lines = [
        `⚠️ **Delete ${world.name}?** This can't be undone.`,
        `fixerupper will forget its ${repo.listCharacters(world.id).length} characters and its saved log of ${repo.countMessages(world.id)} messages.`,
        lastBackup
          ? `Its backups are kept. The latest is from <t:${Math.floor(lastBackup.createdAt.getTime() / 1000)}:R>, so it can be restored with the world's key.`
          : '**This world has no backup**, so its story will be gone for good. Consider `/backup create` first.',
        '',
        `You can also delete its category and ${channels.length} channel${channels.length === 1 ? '' : 's'} in Discord, or keep them as ordinary channels.`,
      ];
      return interaction.editReply({
        content: lines.join('\n'),
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`${COMPONENT_PREFIX}all:${world.id}`).setLabel('Delete world and channels').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(`${COMPONENT_PREFIX}keep:${world.id}`).setLabel('Delete world, keep channels').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(`${COMPONENT_PREFIX}no:${world.id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
        )],
      });
    }

    if (sub === 'info') {
      const world = repo.getWorldByName(guildId, interaction.options.getString('name'));
      if (!world) return interaction.reply({ content: 'No world by that name.', flags: MessageFlags.Ephemeral });
      const chars = repo.listCharacters(world.id);
      const channels = repo.listWorldChannels(world.id);
      const me = repo.getActiveCharacter(world.id, interaction.user.id);
      const lines = [
        `🌍 **${world.name}**`,
        world.description || '_No description._',
        '',
        `**Channels:** ${channels.map((c) => `<#${c.channel_id}>`).join(' ') || 'none'}`,
        `**Characters (${chars.length}):** ${chars.map((c) => c.name).join(', ') || 'none'}`,
        `**You're playing:** ${me ? me.name : 'nobody (you write as yourself)'}`,
      ];
      if (!world.category_id) lines.push('', '⚠️ This world\'s category was deleted in Discord.');
      return interaction.reply({ content: lines.join('\n'), allowedMentions: { parse: [] } });
    }
  },

  // The buttons under /world delete.
  async handleComponent(interaction, { repo }) {
    const [, choice, id] = interaction.customId.split(':');
    if (choice === 'no') return interaction.update({ content: 'Nothing was deleted.', components: [] });
    const world = repo.getWorldById(Number(id));
    if (!world || world.guild_id !== interaction.guildId) return interaction.update({ content: 'That world is already gone.', components: [] });
    if (!canDeleteWorld(world, interaction.user.id, interaction.memberPermissions)) {
      return interaction.update({ content: 'You can\'t delete this world.', components: [] });
    }
    const keepChannels = choice === 'keep';
    // If this button is inside one of the channels being deleted, the reply goes with it.
    const insideWorld = !keepChannels && interaction.channel?.parentId === world.category_id && Boolean(world.category_id);
    await interaction.update({ content: `Deleting **${world.name}**...`, components: [] });
    try {
      const { deletedChannels } = await deleteWorld(interaction.guild, repo, world, { keepChannels });
      if (!insideWorld) {
        await interaction.editReply(keepChannels
          ? `🗑️ Deleted **${world.name}**. Its channels are still in Discord as ordinary channels.`
          : `🗑️ Deleted **${world.name}** and its ${deletedChannels} channel${deletedChannels === 1 ? '' : 's'}.`);
      }
    } catch (err) {
      console.error('World delete failed:', err);
      await interaction.editReply(`Couldn't delete **${world.name}**: ${err.message}. Nothing was removed from fixerupper; check I have Manage Channels and try again.`).catch(() => {});
    }
  },
};
