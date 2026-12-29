'use strict';

/**
 * Six processes that start at the same moment and describe the same things
 * in code, on PostgreSQL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { startFakeProviders } = require('../helpers/fake-providers');
const { pgKnex, makeCore, CREDS } = require('../helpers/core');
const { ensureSchema, dropSchema } = require('../../server/src/store/schema');

let fake;
let knex;

test.before(async () => {
  fake = await startFakeProviders();
  knex = pgKnex();
  await dropSchema(knex);
  await ensureSchema(knex);
});
test.after(() => fake.close());

test('six processes describe the same account, template and settings at once', async () => {
  const cores = [];
  for (let i = 0; i < 6; i += 1) {
    cores.push(await makeCore({ knex: pgKnex(), providers: fake.providers, nodeId: `n${i}` }));
  }
  const start = async (core) => {
    const account = await core.asCode.defineAccount({
      channel: 'telegram',
      provider: 'telegram',
      name: 'Bot',
      config: CREDS.telegram,
    });
    const template = await core.asCode.defineTemplate({
      key: 'pickup',
      language: 'en',
      name: 'Pickup',
      channels: ['telegram', 'sms'],
      message: { text: 'Order {{number}} is ready.' },
      variables: [{ name: 'number', example: 'A-1' }],
    });
    const settings = await core.asCode.updateSettings({ defaultCountry: 'AT' });
    return [account.change, template.change, settings.defaultCountry];
  };

  const first = await Promise.all(cores.map(start));
  for (const n of [0, 1]) assert.equal(first.filter((r) => r[n] === 'created').length, 1);
  assert.ok(first.every((r) => r[2] === 'AT'));
  assert.equal(fake.count('telegram.setWebhook'), 1);

  const second = await Promise.all(cores.map(start));
  assert.ok(second.every((r) => r[0] === 'unchanged' && r[1] === 'unchanged'));
  assert.equal(fake.count('telegram.setWebhook'), 1, 'a second start calls no provider');
  assert.equal((await knex('mg_accounts')).length, 1);
  assert.equal((await knex('mg_templates')).length, 2);
  assert.equal((await knex('mg_claims').where('claim_key', 'like', 'define:%')).length, 0);
});
