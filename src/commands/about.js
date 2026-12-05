const { SlashCommandBuilder } = require('discord.js');

// The AGPL asks that people who use the bot over a network can get its source code.
const SOURCE_URL = 'https://github.com/whizbangpop/fixerupper';

module.exports = {
  data: new SlashCommandBuilder().setName('about').setDescription('About fixerupper and where to find its source code'),
  async execute(interaction) {
    return interaction.reply(
      `🛒 **fixerupper** keeps track of roleplay worlds, characters and sessions.\n`
      + `It's free software under the GNU AGPL v3. Source code: ${SOURCE_URL}`,
    );
  },
};
