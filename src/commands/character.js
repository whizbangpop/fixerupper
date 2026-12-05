const {
  SlashCommandBuilder, MessageFlags, PermissionFlagsBits,
  ActionRowBuilder, StringSelectMenuBuilder, UserSelectMenuBuilder,
} = require('discord.js');

const { resolveWorld, suggestWorlds, worldOption } = require('./shared');
const { worldForChannel } = require('../worldChannels');

const COMPONENT_PREFIX = 'char-assign:';

// Character pictures are links to an image. Discord attachment links expire, so ask for a lasting one.
function cleanAvatar(value) {
  if (!value) return null;
  const url = value.trim();
  if (!/^https:\/\/\S+$/i.test(url) || url.length > 500) throw new Error('The picture must be an https:// link to an image.');
  return url;
}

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

const nameOption = (description = 'Character name') =>
  (o) => o.setName('name').setDescription(description).setRequired(true).setAutocomplete(true);

module.exports = {
  data: new SlashCommandBuilder()
    .setName('character')
    .setDescription('Create characters and choose who you are playing')
    .setDMPermission(false)
    .addSubcommand((s) =>
      s.setName('use').setDescription('Switch to one of your characters; your messages in this world are posted as them')
        .addStringOption(nameOption())
        .addStringOption(worldOption()))
    .addSubcommand((s) =>
      s.setName('off').setDescription('Stop playing a character here and write as yourself')
        .addStringOption(worldOption()))
    .addSubcommand((s) =>
      s.setName('create').setDescription('Create a character in a world')
        .addStringOption((o) => o.setName('name').setDescription('Character name').setRequired(true).setMaxLength(64))
        .addStringOption((o) => o.setName('bio').setDescription('Who they are').setMaxLength(1000))
        .addStringOption((o) => o.setName('avatar').setDescription('Link to a picture for their messages (https://...)').setMaxLength(500))
        .addStringOption(worldOption()))
    .addSubcommand((s) =>
      s.setName('edit').setDescription('Change one of your characters')
        .addStringOption(nameOption())
        .addStringOption((o) => o.setName('bio').setDescription('New bio').setMaxLength(1000))
        .addStringOption((o) => o.setName('avatar').setDescription('New picture link (https://...), or "none"').setMaxLength(500))
        .addStringOption(worldOption()))
    .addSubcommand((s) =>
      s.setName('list').setDescription('List characters in a world').addStringOption(worldOption()))
    .addSubcommand((s) =>
      s.setName('assign').setDescription('Hand a character to the player who plays it (e.g. after an import)')
        .addStringOption((o) => o.setName('name').setDescription('Character name (leave out to pick from a list)').setAutocomplete(true))
        .addUserOption((o) => o.setName('player').setDescription('Who plays them'))
        .addStringOption(worldOption())),

  componentPrefix: COMPONENT_PREFIX,
  assignPrompt,

  // Suggestions while typing: worlds for "world", and characters for "name"
  // (your own, except for assign, which may hand over anyone's).
  async autocomplete(interaction, { repo }) {
    const focused = interaction.options.getFocused(true);
    if (focused.name === 'world') return suggestWorlds(interaction, repo);
    const worldName = interaction.options.getString('world');
    const world = worldName ? repo.getWorldByName(interaction.guildId, worldName) : worldForChannel(repo, interaction.channel);
    if (!world) return interaction.respond([]);
    const typed = String(focused.value ?? '').toLowerCase();
    const all = interaction.options.getSubcommand() === 'assign';
    return interaction.respond(repo.listCharacters(world.id)
      .filter((c) => (all || c.owner_id === interaction.user.id) && c.name.toLowerCase().includes(typed))
      .slice(0, 25).map((c) => ({ name: c.name, value: c.name })));
  },

  async execute(interaction, { repo }) {
    const sub = interaction.options.getSubcommand();
    const world = await resolveWorld(interaction, repo);
    if (!world) return;
    const ephemeral = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

    if (sub === 'create') {
      const name = interaction.options.getString('name').trim();
      if (repo.getCharacterByName(world.id, name)) {
        return interaction.reply({ content: `**${name}** already exists in ${world.name}.`, flags: MessageFlags.Ephemeral });
      }
      let avatarUrl;
      try {
        avatarUrl = cleanAvatar(interaction.options.getString('avatar'));
      } catch (err) {
        return ephemeral(err.message);
      }
      const character = repo.createCharacter({
        worldId: world.id, ownerId: interaction.user.id, name, bio: interaction.options.getString('bio') ?? '', avatarUrl,
      });
      // Your first character in a world becomes your active one automatically.
      const first = !repo.getActiveCharacter(world.id, interaction.user.id);
      if (first) repo.setActiveCharacter(world.id, interaction.user.id, character.id);
      return interaction.reply(`🧑 **${character.name}** has entered **${world.name}**.`
        + (first ? ' Your messages in this world will now be posted as them.' : ` Switch to them with \`/character use name:${character.name}\`.`));
    }

    if (sub === 'use') {
      const character = repo.getCharacterByName(world.id, interaction.options.getString('name'));
      if (!character) return ephemeral(`You have no character by that name in **${world.name}**.`);
      if (character.owner_id !== interaction.user.id) return ephemeral('That character belongs to someone else.');
      repo.setActiveCharacter(world.id, interaction.user.id, character.id);
      return ephemeral(`🎭 You're now **${character.name}** in every channel of **${world.name}**. `
        + 'Start a message with `//` or `((` to talk out of character.');
    }

    if (sub === 'off') {
      repo.clearActiveCharacter(world.id, interaction.user.id);
      return ephemeral(`You're writing as yourself in **${world.name}** now. Use \`/character use\` to pick a character again.`);
    }

    if (sub === 'edit') {
      const character = repo.getCharacterByName(world.id, interaction.options.getString('name'));
      if (!character || character.owner_id !== interaction.user.id) return ephemeral(`You have no character by that name in **${world.name}**.`);
      const bio = interaction.options.getString('bio');
      const avatar = interaction.options.getString('avatar');
      if (bio === null && avatar === null) return ephemeral('Give a new bio or avatar to change.');
      let avatarUrl;
      try {
        avatarUrl = avatar === null ? undefined : avatar.trim().toLowerCase() === 'none' ? null : cleanAvatar(avatar);
      } catch (err) {
        return ephemeral(err.message);
      }
      repo.updateCharacter(character.id, { bio: bio ?? undefined, avatarUrl });
      return ephemeral(`Saved **${character.name}**.`);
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
