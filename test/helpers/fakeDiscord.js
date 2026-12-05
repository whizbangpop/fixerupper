// A pretend Discord server, just enough for the world/channel code and the proxy.
const { ChannelType } = require('discord.js');

let nextId = 100000000000000000n;
const newId = () => String(nextId++);

function fakeGuild(id = 'g1') {
  const cache = new Map();
  const guild = {
    id,
    channels: {
      cache,
      async create({ name, type, parent }) {
        if (guild.refuse) throw new Error('Missing Permissions');
        const channel = fakeChannel({ name: type === ChannelType.GuildCategory ? name : name.toLowerCase().replace(/\s+/g, '-'), type, parentId: parent ?? null });
        channel.guild = guild;
        cache.set(channel.id, channel);
        return channel;
      },
      async fetch(channelId) {
        if (!cache.has(channelId)) throw new Error('Unknown Channel');
        return cache.get(channelId);
      },
    },
  };
  return guild;
}

function fakeChannel({ name, type = ChannelType.GuildText, parentId = null }) {
  const channel = {
    id: newId(), name, type, parentId,
    webhooks: [],
    sent: [],
    isThread: () => false,
    async setName(n) { channel.name = n.toLowerCase().replace(/\s+/g, '-'); return channel; },
    async delete() { channel.guild?.channels.cache.delete(channel.id); channel.deleted = true; },
    async fetchWebhooks() { return channel.webhooks; },
    async createWebhook({ name: whName }) {
      const webhook = {
        id: newId(), name: whName, token: 'tok', owner: { id: 'bot' },
        async send(payload) {
          const message = { id: newId(), ...payload, attachments: new Map() };
          channel.sent.push(message);
          return message;
        },
      };
      channel.webhooks.push(webhook);
      return webhook;
    },
    toString: () => `<#${channel.id}>`,
  };
  return channel;
}

// A message a player typed in a channel.
function fakeMessage({ channel, authorId = 'u1', content = 'Hello', bot = false, attachments = [] }) {
  return {
    id: newId(), guildId: 'g1', channel, content, system: false, webhookId: null,
    author: { id: authorId, bot },
    attachments: new Map(attachments.map((a, i) => [String(i), a])),
    async delete() { this.deleted = true; },
  };
}

module.exports = { fakeGuild, fakeChannel, fakeMessage };
