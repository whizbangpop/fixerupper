const { SlashCommandBuilder } = require('discord.js');
const { publicUrl } = require('../keys');

// The AGPL asks that people who use the bot over a network can get its source code.
const SOURCE_URL = 'https://github.com/whizbangpop/fixerupper';

module.exports = {
  data: new SlashCommandBuilder().setName('about').setDescription('About fixerupper and where to find its source code'),
  async execute(interaction) {
    // Only offer the install link when the bot has a real web address to send people to.
    const invite = process.env.PUBLIC_URL ? `\nAdd it to your own server: <${publicUrl()}/invite>` : '';
    return interaction.reply(
      `🛒 **fixerupper** keeps track of roleplay worlds, their channels and characters.\n`
      + `It's free software under the GNU AGPL v3. Source code: ${SOURCE_URL}${invite}`,
    );
  },
};
