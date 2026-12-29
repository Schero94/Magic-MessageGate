'use strict';

/**
 * PostgreSQL: WhatsApp through Twilio with several processes on one
 * database. Reviews of one template at two Twilio accounts are stored at the
 * same time, the first window messages of one form start together, and a 1.7
 * database is upgraded by several processes at once.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { startFakeProviders } = require('../helpers/fake-providers');
const { pgKnex, makeCore, CREDS } = require('../helpers/core');
const { signTwilio } = require('../../server/src/utils/signatures');
const { changeApproval, remoteOf } = require('../../server/src/core/approvals');
const { DEFAULTS } = require('../../server/src/core/settings');
const { dropSchema, ensureSchema, SCHEMA_VERSION } = require('../../server/src/store/schema');

const NUMBER = '+4930111111';
let fake;
let knex;
test.beforeEach(async () => {
  fake = await startFakeProviders();
  knex = pgKnex();
  await dropSchema(knex);
});
test.afterEach(() => fake.close());

/** @param {string} nodeId @returns {Promise<object>} Core with its own connection pool. */
const coreAs = (nodeId) => makeCore({ knex: pgKnex(), providers: fake.providers, nodeId });

const TEMPLATE = {
  key: 'order_shipped',
  channel: 'whatsapp',
  language: 'de',
  name: 'Bestellung unterwegs',
  category: 'UTILITY',
  content: { body: 'Deine Bestellung ist unterwegs.' },
  variables: [],
};

test('schema: several processes upgrade a 1.7 database, templates keep their approval', async () => {
  await ensureSchema(knex);
  const core = await coreAs('one');
  const { id } = await core.templates.create(TEMPLATE);
  await knex('mg_templates').update({ approval_status: 'APPROVED' });
  await knex.schema.dropTable('mg_window_contents');
  await knex.schema.alterTable('mg_templates', (t) => t.dropColumn('approvals'));
  await knex('mg_meta').where('meta_key', 'schema_version').update({ meta_value: '5' });
  await Promise.all([ensureSchema(knex), ensureSchema(pgKnex()), ensureSchema(pgKnex())]);
  assert.ok(await knex.schema.hasTable('mg_window_contents'));
  assert.ok(await knex.schema.hasColumn('mg_templates', 'approvals'));
  const version = await knex('mg_meta').where('meta_key', 'schema_version').first();
  assert.equal(version.meta_value, String(SCHEMA_VERSION));
  const dto = core.templates.toDto(await core.templates.getRow(id));
  assert.deepEqual(
    [dto.approvalStatus, dto.approvals],
    ['APPROVED', [{ provider: 'meta', status: 'APPROVED', reason: null }]]
  );
});

test('approvals: answers for different accounts stored at the same moment do not overwrite each other', async () => {
  const cores = await Promise.all(['one', 'two', 'three', 'four'].map(coreAs));
  await cores[0].templates.create(TEMPLATE);
  const { id } = await knex('mg_templates').first();
  for (let round = 0; round < 10; round += 1) {
    const written = await Promise.all(
      cores.map((core, i) =>
        changeApproval(core.ctx, id, `twilio:AC${i}`, (entry) => ({ id: `HX${i}`, status: 'PENDING', ...entry, round }))
      )
    );
    assert.ok(written.every(Boolean), 'every answer was stored');
    const stored = remoteOf(await knex('mg_templates').first());
    assert.deepEqual(
      Object.values(stored).map((e) => e.round),
      [round, round, round, round]
    );
  }
});

test('window: first messages of one form from two processes use one resource and arrive once', async () => {
  const one = await coreAs('one');
  await one.settings.save({ ...DEFAULTS, requireConsent: false }, 0);
  const account = await one.accounts.create({
    channel: 'whatsapp',
    provider: 'twilio',
    name: 'WhatsApp (Twilio)',
    config: { accountSid: CREDS.twilio.accountSid, authToken: CREDS.twilio.authToken, from: NUMBER },
  });
  const two = await coreAs('two');
  const row = await one.accounts.getRow(account.id);
  const url = `https://cms.example.test/api/magic-messagegate/webhooks/twilio/${row.webhook_path}`;
  const people = Array.from({ length: 40 }, (_, i) => `+491515000${String(i).padStart(4, '0')}`);
  for (const [i, phone] of people.entries()) {
    const params = {
      AccountSid: CREDS.twilio.accountSid,
      MessageSid: `SM${String(i).padStart(32, '0')}`,
      From: `whatsapp:${phone}`,
      To: `whatsapp:${NUMBER}`,
      Body: 'Hallo?',
    };
    const headers = { 'x-twilio-signature': signTwilio(url, params, CREDS.twilio.authToken) };
    assert.equal((await one.webhooks.twilio(row, { headers, params, url })).status, 200);
    const buttons = [{ payload: 'ok', title: 'Passt' }];
    await one.sender.send({ to: phone, channel: 'whatsapp', text: `Termin ${i}?`, buttons });
  }
  fake.setDelay(20);
  const drain = async (core) => {
    for (let i = 0; i < 40; i += 1) if (!(await core.outbox.tick()).claimed) return;
  };
  await Promise.all([drain(one), drain(two)]);
  await drain(one);
  const sent = fake.of('twilio.send').map((r) => r.form.To);
  assert.equal(sent.length, 40, 'nobody got it twice');
  assert.equal(new Set(sent).size, 40);
  assert.equal((await knex('mg_window_contents')).length, 1);
  assert.equal(fake.twilioContents.size, 1, 'a double was removed again');
  const states = await knex('mg_messages').distinct('status');
  assert.deepEqual(states, [{ status: 'sent' }]);
});
