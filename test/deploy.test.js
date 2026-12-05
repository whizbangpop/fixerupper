const test = require('node:test');
const assert = require('node:assert');
const { Routes } = require('discord.js');
const { deployCommands, clearCommands } = require('../src/deploy-commands');

const fakeRest = () => { const calls = []; return { calls, put: async (route, { body }) => calls.push([route, body.length]) }; };

test('with a server ID: registers there and empties the global list', async () => {
  const rest = fakeRest();
  await deployCommands(rest, { clientId: 'app', guildId: 'g1', body: [{}, {}] });
  assert.deepStrictEqual(rest.calls, [[Routes.applicationGuildCommands('app', 'g1'), 2], [Routes.applicationCommands('app'), 0]]);
});

test('without a server ID: registers globally only', async () => {
  const rest = fakeRest();
  await deployCommands(rest, { clientId: 'app', body: [{}] });
  assert.deepStrictEqual(rest.calls, [[Routes.applicationCommands('app'), 1]]);
});

test('clear empties global, and the server list when given', async () => {
  const rest = fakeRest();
  await clearCommands(rest, { clientId: 'app', guildId: 'g1' });
  assert.deepStrictEqual(rest.calls, [[Routes.applicationCommands('app'), 0], [Routes.applicationGuildCommands('app', 'g1'), 0]]);
});
