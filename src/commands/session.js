const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { parseMessageId, toImportRecord, fetchHistory } = require('../importer');
const { assignPrompt } = require('./character');

const DEFAULT_IMPORT_LIMIT = 5000;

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
    .addSubcommand((s) => s.setName('status').setDescription('Show the session running in this channel'))
    .addSubcommand((s) =>
      s.setName('import').setDescription('Import a roleplay already written in this channel, as a past session')
        .addStringOption((o) => o.setName('world').setDescription('World to import into').setRequired(true))
        .addStringOption((o) => o.setName('title').setDescription('Session title').setRequired(true).setMaxLength(100))
        .addStringOption((o) => o.setName('from').setDescription('Link or ID of the first message to include (default: the whole channel)'))
        .addIntegerOption((o) => o.setName('limit').setDescription(`Most messages to read, newest first (default ${DEFAULT_IMPORT_LIMIT})`)
          .setMinValue(1).setMaxValue(50000))),

  async execute(interaction, { repo }) {
    const sub = interaction.options.getSubcommand();
    if (sub === 'import') return importChannel(interaction, repo);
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

// /session import: reads this channel's history and stores it as an ended session.
// Characters are recognised by the name shown on proxy-bot (webhook) messages; new ones
// are given to the importer, who is then asked who really plays each one.
async function importChannel(interaction, repo) {
  const world = repo.getWorldByName(interaction.guildId, interaction.options.getString('world'));
  if (!world) return interaction.reply({ content: 'No world by that name.', flags: MessageFlags.Ephemeral });
  if (world.created_by !== interaction.user.id && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return interaction.reply({ content: 'Only the world\'s creator, or someone with Manage Server, can import into it.', flags: MessageFlags.Ephemeral });
  }
  const fromOption = interaction.options.getString('from');
  const fromId = fromOption ? parseMessageId(fromOption) : null;
  if (fromOption && !fromId) {
    return interaction.reply({ content: 'That doesn\'t look like a message link or ID. Right-click a message and choose Copy Message Link.', flags: MessageFlags.Ephemeral });
  }
  const channel = interaction.channel;
  if (!channel?.messages) return interaction.reply({ content: 'I can only import from a text channel or thread.', flags: MessageFlags.Ephemeral });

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
  const result = repo.importSession({
    worldId: world.id, channelId: channel.id, title: interaction.options.getString('title'),
    importedBy: interaction.user.id, messages: records,
  });
  if (!result.session) {
    return interaction.editReply(result.duplicates
      ? `Nothing new to import: all ${result.duplicates} messages are already in **${world.name}**.`
      : 'I didn\'t find any roleplay messages to import here.');
  }

  const lines = [
    `📥 Imported **${result.imported}** messages into **${world.name}** as the session **${result.session.title}**.`,
  ];
  if (result.duplicates) lines.push(`Skipped ${result.duplicates} that were already in this world.`);
  if (history.truncated) lines.push(`I stopped after the newest ${history.messages.length} messages; older ones weren't read. Use \`limit\` or \`from\` to go further back.`);
  if (result.existing.length) lines.push(`Matched existing characters: ${result.existing.map((c) => c.name).join(', ')}.`);
  if (result.created.length) {
    lines.push(`New characters, held by you for now: ${result.created.map((c) => c.name).join(', ')}.`);
  }
  await interaction.editReply(lines.join('\n'));
  await channel.send({
    content: `📥 <@${interaction.user.id}> imported this channel's roleplay into **${world.name}** (${result.imported} messages).`,
    allowedMentions: { parse: [] },
  }).catch(() => {});
  // Ask the importer who plays each new character.
  if (result.created.length) {
    await interaction.followUp({ ...assignPrompt(repo, world, interaction.user.id), flags: MessageFlags.Ephemeral });
  }
}
