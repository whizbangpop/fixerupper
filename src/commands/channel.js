const {
  SlashCommandBuilder, MessageFlags, ChannelType, PermissionFlagsBits,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const { parseMessageId, toImportRecord, fetchHistory } = require('../importer');
const { canManageWorld, addChannel, renameChannel, deleteChannel, worldForChannel } = require('../worldChannels');
const { resolveWorld, suggestWorlds, worldOption } = require('./shared');
const { assignPrompt } = require('./character');

const COMPONENT_PREFIX = 'channel-delete:';
const DEFAULT_IMPORT_LIMIT = 5000;

const channelOption = (o) => o.setName('channel').setDescription('Which channel (default: this one)')
  .addChannelTypes(ChannelType.GuildText);

const deny = (interaction, text) => interaction.reply({ content: text, flags: MessageFlags.Ephemeral });

// The world a target channel belongs to, or an error reply.
async function targetChannel(interaction, repo) {
  const channel = interaction.options.getChannel('channel') ?? interaction.channel;
  const world = worldForChannel(repo, channel);
  if (!world) {
    await deny(interaction, `${channel} isn't part of a world. World channels live in the world's category.`);
    return {};
  }
  if (!canManageWorld(world, interaction.user.id, interaction.memberPermissions)) {
    await deny(interaction, 'Only the world\'s creator, or someone with Manage Channels, can do that.');
    return {};
  }
  return { channel, world };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('channel')
    .setDescription('Add, rename or delete a world\'s channels')
    .setDMPermission(false)
    .addSubcommand((s) =>
      s.setName('add').setDescription('Add a channel to a world')
        .addStringOption((o) => o.setName('name').setDescription('Channel name').setRequired(true).setMaxLength(100))
        .addStringOption(worldOption()))
    .addSubcommand((s) =>
      s.setName('rename').setDescription('Rename one of a world\'s channels')
        .addStringOption((o) => o.setName('name').setDescription('New name').setRequired(true).setMaxLength(100))
        .addChannelOption(channelOption))
    .addSubcommand((s) =>
      s.setName('delete').setDescription('Delete one of a world\'s channels (its story stays in the world\'s log)')
        .addChannelOption(channelOption))
    .addSubcommand((s) =>
      s.setName('import').setDescription('Save a roleplay already written in this channel to the world\'s log')
        .addStringOption((o) => o.setName('from').setDescription('Link or ID of the first message to include (default: the whole channel)'))
        .addIntegerOption((o) => o.setName('limit').setDescription(`Most messages to read, newest first (default ${DEFAULT_IMPORT_LIMIT})`)
          .setMinValue(1).setMaxValue(50000))),

  componentPrefix: COMPONENT_PREFIX,
  autocomplete: suggestWorlds,

  async execute(interaction, { repo }) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'add') {
      const world = await resolveWorld(interaction, repo);
      if (!world) return;
      if (!canManageWorld(world, interaction.user.id, interaction.memberPermissions)) {
        return deny(interaction, 'Only the world\'s creator, or someone with Manage Channels, can add channels.');
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const channel = await addChannel(interaction.guild, repo, world, interaction.options.getString('name'));
        return interaction.editReply(`➕ Added ${channel} to **${world.name}**.`);
      } catch (err) {
        console.error(err);
        return interaction.editReply(`Couldn't add the channel: ${err.message}`);
      }
    }

    if (sub === 'rename') {
      const { channel, world } = await targetChannel(interaction, repo);
      if (!channel) return;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const renamed = await renameChannel(interaction.guild, repo, world, channel.id, interaction.options.getString('name'));
        return interaction.editReply(`✏️ Renamed to ${renamed}.`);
      } catch (err) {
        console.error(err);
        return interaction.editReply(`Couldn't rename the channel: ${err.message}`);
      }
    }

    if (sub === 'delete') {
      const { channel, world } = await targetChannel(interaction, repo);
      if (!channel) return;
      // Deleting a Discord channel can't be undone, so ask first.
      return interaction.reply({
        content: `Delete ${channel} from **${world.name}**? Its messages disappear from Discord, `
          + 'but the story saved by fixerupper stays in the world\'s log and backups.',
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`${COMPONENT_PREFIX}yes:${channel.id}`).setLabel('Delete channel').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(`${COMPONENT_PREFIX}no:${channel.id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
        )],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (sub === 'import') return importChannel(interaction, repo);
  },

  async handleComponent(interaction, { repo }) {
    const [, answer, channelId] = interaction.customId.split(':');
    if (answer !== 'yes') return interaction.update({ content: 'Nothing was deleted.', components: [] });
    const channel = interaction.guild.channels.cache.get(channelId);
    const world = channel && worldForChannel(repo, channel);
    if (!world) return interaction.update({ content: 'That channel is already gone, or isn\'t in a world any more.', components: [] });
    if (!canManageWorld(world, interaction.user.id, interaction.memberPermissions)) {
      return interaction.update({ content: 'You can\'t delete that channel.', components: [] });
    }
    const name = channel.name;
    // If the channel being deleted is this one, the reply can't be edited afterwards.
    if (channelId !== interaction.channelId) await interaction.update({ content: `Deleting #${name}...`, components: [] });
    else await interaction.deferUpdate();
    try {
      await deleteChannel(interaction.guild, repo, world, channelId);
      if (channelId !== interaction.channelId) await interaction.editReply(`🗑️ Deleted #${name}. Its story is still in **${world.name}**'s log.`);
    } catch (err) {
      console.error(err);
      await interaction.editReply(`Couldn't delete the channel: ${err.message}`).catch(() => {});
    }
  },
};

// /channel import: reads this channel's history into the world's log. Characters are
// recognised by the name shown on proxy-bot (webhook) messages; new ones are given to the
// importer, who is then asked who really plays each one.
async function importChannel(interaction, repo) {
  const channel = interaction.channel;
  const world = worldForChannel(repo, channel);
  if (!world) return deny(interaction, 'Use this in one of a world\'s channels. To bring an old channel into a world, drag it into the world\'s category first.');
  if (world.created_by !== interaction.user.id && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return deny(interaction, 'Only the world\'s creator, or someone with Manage Server, can import into it.');
  }
  const fromOption = interaction.options.getString('from');
  const fromId = fromOption ? parseMessageId(fromOption) : null;
  if (fromOption && !fromId) return deny(interaction, 'That doesn\'t look like a message link or ID. Right-click a message and choose Copy Message Link.');
  if (!channel?.messages) return deny(interaction, 'I can only import from a text channel.');

  // Reading a long channel takes a while, far past Discord's 3-second reply window.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let history;
  try {
    history = await fetchHistory(channel, {
      fromId,
      max: interaction.options.getInteger('limit') ?? DEFAULT_IMPORT_LIMIT,
      onProgress: (n) => n && interaction.editReply(`📥 Reading this channel... ${n.toLocaleString('en')} messages so far.`).catch(() => {}),
    });
  } catch (err) {
    console.error('Import: could not read channel history:', err);
    return interaction.editReply('I couldn\'t read this channel\'s history. Check that I have **View Channel** and **Read Message History** here.');
  }

  const records = history.messages.map(toImportRecord).filter(Boolean);
  const result = repo.importMessages({ worldId: world.id, channelId: channel.id, importedBy: interaction.user.id, messages: records });
  if (!result.imported) {
    return interaction.editReply(result.duplicates
      ? `Nothing new to import: all ${result.duplicates} messages are already in **${world.name}**.`
      : 'I didn\'t find any roleplay messages to import here.');
  }
  const lines = [`📥 Saved **${result.imported}** messages from this channel to **${world.name}**'s log.`];
  if (result.duplicates) lines.push(`Skipped ${result.duplicates} that were already saved.`);
  if (history.truncated) lines.push(`I stopped after the newest ${history.messages.length} messages; older ones weren't read. Use \`limit\` or \`from\` to go further back.`);
  if (result.existing.length) lines.push(`Matched existing characters: ${result.existing.map((c) => c.name).join(', ')}.`);
  if (result.created.length) lines.push(`New characters, held by you for now: ${result.created.map((c) => c.name).join(', ')}.`);
  await interaction.editReply(lines.join('\n'));
  if (result.created.length) {
    await interaction.followUp({ ...assignPrompt(repo, world, interaction.user.id), flags: MessageFlags.Ephemeral });
  }
}
