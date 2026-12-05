// Reads a channel's past messages so an existing roleplay can be imported.
//
// Roleplays are often written through "proxy" bots such as Tupperbox or PluralKit:
// the player types, and the bot reposts the text through a webhook under the
// character's name and picture. In those messages, the name shown on the message
// (the webhook's per-message "bot name") is the character. The webhook's own name,
// set in the channel settings, is the same for every character, so it is ignored.

// Discord IDs are big numbers. A message link ends with the message ID.
function parseMessageId(value) {
  const match = String(value ?? '').match(/(\d{17,20})\s*$/);
  return match ? match[1] : null;
}

// SQLite's datetime('now') format, so imported times sort with live ones.
const sqlTime = (date) => date.toISOString().slice(0, 19).replace('T', ' ');

/**
 * Turns one discord.js Message into a record for repo.importMessages, or null to skip it.
 * - Webhook messages: the character is the name shown on the message (author.username).
 * - Messages from people: kept, but not tagged with a character (they may be out of character).
 * - Bots (including fixerupper), replies to slash commands, and system messages are skipped.
 */
function toImportRecord(message) {
  if (message.system) return null;
  // Replies to slash commands also carry a webhook ID: the bot's own application ID.
  const viaWebhook = Boolean(message.webhookId) && message.webhookId !== message.applicationId;
  if (message.author.bot && !viaWebhook) return null;

  const attachments = [...(message.attachments?.values?.() ?? [])].map((a) => a.url);
  const content = [message.content, ...attachments].filter(Boolean).join('\n');
  if (!content) return null;

  const characterName = viaWebhook ? String(message.author.username ?? '').trim().slice(0, 64) || null : null;
  return {
    discordMessageId: message.id,
    authorId: message.author.id,
    characterName,
    content,
    createdAt: sqlTime(message.createdAt),
  };
}

/**
 * Reads a channel's history, oldest first.
 * @param channel   a discord.js text channel or thread
 * @param fromId    optional: the first (oldest) message to include
 * @param max       stop after this many messages, counting from the newest
 * @param onProgress called with the number read so far, every 1,000 messages
 */
async function fetchHistory(channel, { fromId = null, max = 5000, onProgress = () => {} } = {}) {
  const from = fromId ? BigInt(fromId) : null;
  const collected = [];
  let before;
  let reachedStart = false;
  while (collected.length < max && !reachedStart) {
    const page = await channel.messages.fetch({ limit: Math.min(100, max - collected.length), before, cache: false });
    if (!page.size) break;
    for (const message of page.values()) { // newest first
      if (from !== null && BigInt(message.id) < from) {
        reachedStart = true;
        break;
      }
      collected.push(message);
    }
    before = page.last().id;
    if (collected.length % 1000 < 100) await onProgress(collected.length);
  }
  return {
    messages: collected.reverse(),
    // True when there may be older messages we didn't read because of the limit.
    truncated: !reachedStart && collected.length >= max,
  };
}

module.exports = { parseMessageId, toImportRecord, fetchHistory, sqlTime };
