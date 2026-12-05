// Character proxying: when a player writes in one of a world's channels while
// playing a character, fixerupper deletes their message and posts the same words
// under the character's name and picture, using a webhook. The posted message is
// saved to the world's log.
//
// - Your character follows you to every channel in the same world, but not to other worlds.
// - Start a message with // or (( to talk out of character: it's left alone and not saved.
// - Not playing a character in this world? Your messages are left alone.
const { worldForChannel } = require('./worldChannels');

const OOC_PREFIXES = ['//', '(('];
const MAX_LENGTH = 2000;
const WEBHOOK_NAME = 'fixerupper';

const isOutOfCharacter = (content) => OOC_PREFIXES.some((p) => content.trimStart().startsWith(p));

// Splits long text into pieces Discord will accept, preferring to break at new lines.
function splitContent(text, max = MAX_LENGTH) {
  const parts = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max / 2) cut = rest.lastIndexOf(' ', max);
    if (cut < max / 2) cut = max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest) parts.push(rest);
  return parts;
}

// Discord rejects webhook names containing "discord" or "clyde", and names over 80 characters.
function webhookUsername(name) {
  return name.replace(/discord/gi, 'd1scord').replace(/clyde/gi, 'clyd3').slice(0, 80);
}

function createProxy({ repo, botUserId }) {
  const webhooks = new Map(); // channel id -> webhook

  async function webhookFor(channel) {
    if (webhooks.has(channel.id)) return webhooks.get(channel.id);
    const existing = (await channel.fetchWebhooks()).find((w) => w.owner?.id === botUserId() && w.token);
    const webhook = existing ?? await channel.createWebhook({ name: WEBHOOK_NAME, reason: 'fixerupper character messages' });
    webhooks.set(channel.id, webhook);
    return webhook;
  }

  // Returns true if the message was reposted as a character.
  async function handleMessage(message) {
    if (message.author.bot || message.webhookId || message.system || !message.guildId) return false;
    const world = worldForChannel(repo, message.channel);
    if (!world) return false;
    const files = [...(message.attachments?.values?.() ?? [])].map((a) => ({ attachment: a.url, name: a.name }));
    const content = message.content ?? '';
    if (!content && !files.length) return false;
    if (content && isOutOfCharacter(content)) return false;
    const character = repo.getActiveCharacter(world.id, message.author.id);
    if (!character) return false;

    const thread = message.channel.isThread?.() ? message.channel : null;
    const parent = thread ? message.channel.parent : message.channel;
    let webhook;
    try {
      webhook = await webhookFor(parent);
    } catch (err) {
      console.error(`Proxy: no webhook in #${parent.name} (needs Manage Webhooks):`, err.message);
      return false;
    }

    const pieces = content ? splitContent(content) : [''];
    const sent = [];
    try {
      for (const [i, piece] of pieces.entries()) {
        sent.push(await webhook.send({
          content: piece || undefined,
          files: i === pieces.length - 1 ? files : [],
          username: webhookUsername(character.name),
          avatarURL: character.avatar_url || undefined,
          threadId: thread?.id,
          // Ping people the player mentioned, but never @everyone or roles.
          allowedMentions: { parse: ['users'] },
        }));
      }
    } catch (err) {
      if (err.code === 10015) webhooks.delete(parent.id); // webhook was deleted; make a new one next time
      console.error('Proxy: could not post as character:', err.message);
      return false;
    }

    await message.delete().catch((err) => console.error('Proxy: could not delete original (needs Manage Messages):', err.message));
    const attachmentLinks = sent.flatMap((m) => [...(m.attachments?.values?.() ?? [])].map((a) => a.url));
    repo.logMessage({
      worldId: world.id,
      channelId: parent.id, // threads are logged under their channel
      discordMessageId: sent[0].id,
      authorId: message.author.id,
      characterId: character.id,
      content: [content, ...attachmentLinks].filter(Boolean).join('\n'),
    });
    return true;
  }

  return { handleMessage, forgetWebhook: (channelId) => webhooks.delete(channelId) };
}

module.exports = { createProxy, splitContent, isOutOfCharacter, webhookUsername };
