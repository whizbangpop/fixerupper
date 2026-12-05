const {
  SlashCommandBuilder, MessageFlags, PermissionFlagsBits,
  ActionRowBuilder, StringSelectMenuBuilder, UserSelectMenuBuilder,
} = require('discord.js');

const COMPONENT_PREFIX = 'char-assign:';

// Who may hand a character to someone else: whoever holds it now, or a Manage Server member.
const canAssign = (interaction, character) =>
  character.owner_id === interaction.user.id || interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);

// The private "who plays these?" prompt, for imported characters the user still holds.
// Pick a character from the first menu, then the player from the second.
function assignPrompt(repo, world, userId, note = '') {
  const waiting = repo.listCharactersNeedingOwner(world.id, userId);
  const head = note ? `${note}\n\n` : '';
  if (!waiting.length) {
    return { content: `${head}No imported characters in **${world.name}** are waiting for a player.`, components: [] };
  }
  const shown = waiting.slice(0, 25); // Discord's limit for one menu
  return {
    content: `${head}**${waiting.length}** imported character${waiting.length === 1 ? ' is' : 's are'} still held by you in **${world.name}**. `
      + 'Pick one, then pick the player who plays it.'
      + (waiting.length > shown.length ? ` (Showing the first ${shown.length}; the rest appear as you go.)` : ''),
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`${COMPONENT_PREFIX}pick:${world.id}`)
      .setPlaceholder('Choose a character')
      .addOptions(shown.map((c) => ({ label: c.name, value: String(c.id) }))))],
  };
}

function playerPrompt(character) {
  return {
    content: `Who plays **${character.name}**?`,
    components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder()
      .setCustomId(`${COMPONENT_PREFIX}user:${character.id}`)
      .setPlaceholder('Choose a player'))],
  };
}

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
      s.setName('list').setDescription('List characters in a world').addStringOption(worldOption))
    .addSubcommand((s) =>
      s.setName('assign').setDescription('Hand a character to the player who plays it (e.g. after an import)')
        .addStringOption(worldOption)
        .addStringOption((o) => o.setName('name').setDescription('Character name (leave out to pick from a list)'))
        .addUserOption((o) => o.setName('player').setDescription('Who plays them'))),

  componentPrefix: COMPONENT_PREFIX,
  assignPrompt,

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
      return interaction.reply({
        content: chars.map((c) => `• **${c.name}** (<@${c.owner_id}>${c.needs_owner ? ', waiting for a player' : ''})${c.bio ? ` — ${c.bio}` : ''}`).join('\n'),
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'assign') {
      const name = interaction.options.getString('name');
      const player = interaction.options.getUser('player');
      if (!name) return interaction.reply({ ...assignPrompt(repo, world, interaction.user.id), flags: MessageFlags.Ephemeral });
      const character = repo.getCharacterByName(world.id, name);
      if (!character) return interaction.reply({ content: 'No character by that name here.', flags: MessageFlags.Ephemeral });
      if (!canAssign(interaction, character)) {
        return interaction.reply({ content: 'Only the player who has this character, or someone with Manage Server, can hand it over.', flags: MessageFlags.Ephemeral });
      }
      if (!player) return interaction.reply({ ...playerPrompt(character), flags: MessageFlags.Ephemeral });
      if (player.bot) return interaction.reply({ content: 'Characters can only go to people, not bots.', flags: MessageFlags.Ephemeral });
      repo.reassignCharacter(character.id, player.id);
      return interaction.reply(`🤝 **${character.name}** is now played by <@${player.id}> in **${world.name}**.`);
    }
  },

  // The two menus from the "who plays these?" prompt.
  async handleComponent(interaction, { repo }) {
    const [, step, id] = interaction.customId.split(':');
    if (step === 'pick') {
      const character = repo.getCharacterById(Number(interaction.values[0]));
      if (!character || !canAssign(interaction, character)) {
        const world = repo.getWorldById(Number(id));
        return interaction.update(world ? assignPrompt(repo, world, interaction.user.id, 'That character has already been handed over.')
          : { content: 'That world no longer exists.', components: [] });
      }
      return interaction.update(playerPrompt(character));
    }
    if (step === 'user') {
      const character = repo.getCharacterById(Number(id));
      if (!character) return interaction.update({ content: 'That character no longer exists.', components: [] });
      const world = repo.getWorldById(character.world_id);
      if (!canAssign(interaction, character)) {
        return interaction.update(assignPrompt(repo, world, interaction.user.id, `**${character.name}** isn't yours to hand over any more.`));
      }
      const player = interaction.users.first();
      if (player.bot) return interaction.update({ ...playerPrompt(character), content: `Characters can only go to people, not bots. Who plays **${character.name}**?` });
      repo.reassignCharacter(character.id, player.id);
      return interaction.update(assignPrompt(repo, world, interaction.user.id, `✅ **${character.name}** now belongs to <@${player.id}>.`));
    }
  },
};
