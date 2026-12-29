'use strict';

/**
 * The channel cascade RCS → WhatsApp → Telegram → SMS: the next channel
 * takes over after a failure, or after a time limit without a delivery
 * report; never because a result is unknown, and never twice.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { DEFAULTS } = require('../server/src/core/settings');
const { SANDBOX_NUMBERS } = require('../server/src/testing/numbers');
const { startFakeProviders } = require('./helpers/fake-providers');
const { makeCore, CREDS, PHONE } = require('./helpers/core');
const { allChannels, SERVICE } = require('./helpers/channels');

let fake;
test.before(async () => {
  fake = await startFakeProviders();
});
test.after(() => fake.close());
test.beforeEach(() => fake.reset());

const MINUTE = 60_000;
const path = (rows) => rows.map((r) => [r.channel, r.status]);

test('new installations: RCS, WhatsApp, Telegram, then SMS; each failure moves on by one', async () => {
  const core = await allChannels(fake);
  assert.deepEqual((await core.settings.get()).routing.defaultChain, ['rcs', 'whatsapp', 'telegram', 'sms']);
  await core.compose();
  const { id, channel } = await core.sendIt();
  assert.equal(channel, 'rcs');
  await core.work();
  await core.hook.status(await core.outbox.getRow(id), 'failed', 63036);
  await core.work();
  await core.hook.status((await core.rowsOf()).at(-1), 'failed', 131026);
  fake.queue('telegram.send', {
    status: 403,
    json: { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' },
  });
  await core.work();
  assert.deepEqual(path(await core.rowsOf()), [
    ['rcs', 'failed'],
    ['whatsapp', 'failed'],
    ['telegram', 'failed'],
    ['sms', 'sent'],
  ]);
  // What was learned is used next time: straight to SMS.
  core.advance(MINUTE);
  const next = await core.sendIt();
  assert.equal(next.channel, 'sms');
  const detail = await core.messageLog.get(next.id);
  assert.deepEqual(detail.skipped, [
    { channel: 'rcs', code: 'RCS_NOT_CAPABLE' },
    { channel: 'whatsapp', code: 'SUPPRESSED' },
    { channel: 'telegram', code: 'SUPPRESSED' },
  ]);
});

test('channels that were never set up are neither an error nor an entry in the log', async () => {
  const core = await allChannels(fake);
  for (const channel of ['rcs', 'whatsapp', 'telegram'])
    await core.knex('mg_accounts').where('channel', channel).update({ is_active: false });
  await core.templates.create({
    key: 'plain',
    channel: 'sms',
    language: 'de',
    name: 'Plain',
    content: { text: 'Hallo' },
  });
  const { id } = await core.sender.send({ to: PHONE, template: 'plain' });
  assert.deepEqual((await core.messageLog.get(id)).skipped, []);
  await core.contacts.setConsent(core.contact.id, 'sms', 'revoked', 'test');
  await assert.rejects(core.sender.send({ to: PHONE, template: 'plain' }), { code: 'NO_CONSENT' });
});

test('saved settings keep their order and get no time limit; SMS must be last in every new order', async () => {
  const core = await makeCore({ providers: fake.providers });
  const saved = { ...DEFAULTS, routing: { defaultChain: ['sms', 'whatsapp'], rules: [] } };
  await core.knex('mg_meta').insert({
    meta_key: 'settings',
    meta_value: JSON.stringify(saved),
    revision: 1,
    updated_at: 1,
  });
  const { value } = await core.settings.getWithRevision();
  assert.deepEqual(value.routing, { defaultChain: ['sms', 'whatsapp'], nextChannelAfterMinutes: 0, rules: [] });

  // Saving something else does not touch or refuse the old order.
  const kept = await core.settings.save({ ...value, defaultCountry: 'AT' }, 1);
  assert.deepEqual(kept.value.routing.defaultChain, ['sms', 'whatsapp']);
  const change = (routing) => core.settings.save({ ...value, routing: { ...value.routing, ...routing } }, 2);
  await assert.rejects(change({ defaultChain: ['sms', 'rcs'] }), (e) => e.details.reason === 'sms-last');
  const rule = { id: 'r1', name: 'x', templateKeys: [], countries: [], tags: [], chain: ['sms', 'telegram'] };
  await assert.rejects(change({ rules: [rule] }), (e) => e.details.path === 'routing.rules.0.chain');
  const ok = await change({ defaultChain: ['whatsapp', 'sms', 'email'] });
  assert.deepEqual(ok.value.routing.defaultChain, ['whatsapp', 'sms', 'email']);
});

test('time limit: without a delivery report the next channel takes over once', async () => {
  const core = await allChannels(fake, { routing: { nextChannelAfterMinutes: 10 } });
  await core.compose();
  const { id } = await core.sendIt({ channel: 'auto' });
  await core.work();
  const sent = await core.outbox.detail(id);
  assert.equal(sent.nextChannelAt, core.ctx.now() + 10 * MINUTE);
  core.advance(9 * MINUTE);
  await core.work();
  assert.equal((await core.rowsOf()).length, 1);
  core.advance(MINUTE);
  await core.work();
  await core.work();
  assert.deepEqual(path(await core.rowsOf()), [
    ['rcs', 'sent'],
    ['whatsapp', 'sent'],
  ]);
  const detail = await core.outbox.detail(id);
  assert.equal(detail.status, 'sent', 'the first message is not called failed: it may still arrive');
  assert.ok(detail.timeline.some((e) => e.type === 'not-delivered'));

  // A late failure of the first message must not start a second chain.
  await core.hook.status(await core.outbox.getRow(id), 'failed', 30008);
  await core.work();
  assert.equal((await core.rowsOf()).length, 2);

  // Telegram reports no deliveries: accepted there ends the chain.
  core.advance(10 * MINUTE);
  await core.work();
  core.advance(60 * MINUTE);
  await core.work();
  assert.deepEqual(path(await core.rowsOf()), [
    ['rcs', 'failed'],
    ['whatsapp', 'sent'],
    ['telegram', 'sent'],
  ]);
});

test('time limit: a delivery, a read or an answer keeps the message where it is', async () => {
  const core = await allChannels(fake, { routing: { nextChannelAfterMinutes: 10 } });
  await core.compose();
  const go = async (then) => {
    const { id } = await core.sendIt();
    await core.work();
    await then(await core.outbox.getRow(id));
    core.advance(11 * MINUTE);
    await core.work();
  };
  await go((row) => core.hook.status(row, 'delivered'));
  await go((row) => core.hook.status(row, 'read'));
  await go((row) => core.hook.answer(row, PHONE, '424242', { title: 'Ja', payload: 'yes' }));
  assert.deepEqual(
    (await core.rowsOf()).map((r) => r.channel),
    ['rcs', 'rcs', 'rcs']
  );
});

test('time limit: per message, off, and never past the deadline', async () => {
  const core = await allChannels(fake);
  await core.compose();
  await core.sendIt();
  await core.sendIt({ fallbackAfterMinutes: 5 });
  await core.sendIt({ fallbackAfterMinutes: 5, notAfter: core.ctx.now() + 3 * MINUTE });
  await core.work();
  core.advance(5 * MINUTE);
  await core.work();
  const rows = await core.rowsOf();
  assert.deepEqual(
    rows.map((r) => [r.channel, r.fallback_of]),
    [
      ['rcs', null],
      ['rcs', null],
      ['rcs', null],
      ['whatsapp', rows[1].id],
    ]
  );
  await assert.rejects(core.sendIt({ fallbackAfterMinutes: 1441 }), { code: 'INVALID_REQUEST' });
});

test('an unknown result never starts another channel', async () => {
  const core = await allChannels(fake, { routing: { nextChannelAfterMinutes: 1 } });
  await core.compose();
  fake.queue('twilio.send', { destroy: true });
  const { id } = await core.sendIt();
  await core.work();
  assert.equal((await core.outbox.getRow(id)).status, 'uncertain');
  core.advance(24 * 60 * MINUTE);
  await core.work();
  assert.equal((await core.rowsOf()).length, 1);
});

test('a process that dies between the failure and the next channel: another one continues, once', async () => {
  const core = await allChannels(fake);
  await core.compose();
  const { id } = await core.sendIt();
  await core.work();
  core.outbox.setFailureHandler(async () => {
    throw new Error('process died');
  });
  await assert.rejects(core.hook.status(await core.outbox.getRow(id), 'failed', 63036));
  assert.equal((await core.rowsOf()).length, 1);
  core.outbox.setFailureHandler((row, code) => core.sender.onFailure(row, code));
  await core.work();
  assert.equal((await core.rowsOf()).length, 1, 'the other process first gets time to finish');
  core.advance(30_000);
  await Promise.all([core.outbox.advance(), core.outbox.advance()]);
  await core.work();
  assert.deepEqual(path(await core.rowsOf()), [
    ['rcs', 'failed'],
    ['whatsapp', 'sent'],
  ]);

  // The next message was queued, but the process died before it noted that.
  await core.knex('mg_messages').where('document_id', id).update({ advance_at: core.ctx.now(), advanced_at: null });
  await core.contacts.setConsent(core.contact.id, 'whatsapp', 'revoked', 'test');
  await core.work();
  assert.equal((await core.rowsOf()).length, 2, 'not even when another channel would be chosen now');
});

test('a delivery report that is faster than the answer to our request is not lost', async () => {
  const core = await allChannels(fake);
  await core.compose();
  const { id } = await core.sendIt({ channel: 'whatsapp' });
  const early = { channel: 'whatsapp', provider_message_id: 'wamid.EARLY1' };
  await core.hook.status(early, 'delivered');
  await core.hook.status(early, 'read');
  fake.queue('meta.send', { status: 200, json: { messages: [{ id: 'wamid.EARLY1' }] } });
  await core.work();
  const detail = await core.outbox.detail(id);
  assert.equal(detail.status, 'read');
  assert.deepEqual(
    detail.timeline.map((e) => e.type),
    ['queued', 'sent', 'delivered', 'read']
  );
  assert.equal((await core.knex('mg_early_statuses')).length, 0);

  // Reports for messages of another system are dropped after an hour.
  await core.hook.status({ channel: 'whatsapp', provider_message_id: 'wamid.OTHER' }, 'delivered');
  assert.equal((await core.knex('mg_early_statuses')).length, 1);
  core.advance(2 * 60 * MINUTE);
  await core.outbox.maintain();
  assert.equal((await core.knex('mg_early_statuses')).length, 0);
});

test('delivered and read at the same moment: both are kept', async () => {
  const core = await allChannels(fake);
  await core.compose();
  const { id } = await core.sendIt({ channel: 'whatsapp' });
  await core.work();
  const row = await core.outbox.getRow(id);
  await Promise.all([core.hook.status(row, 'read'), core.hook.status(row, 'delivered'), core.hook.status(row, 'sent')]);
  assert.equal((await core.outbox.getRow(id)).status, 'read');
});

test('sandbox: the whole cascade can be tried without a provider', async () => {
  const clock = { t: 1_800_000_000_000 };
  const core = await makeCore({ config: { providers: { mode: 'sandbox' } }, now: () => clock.t });
  await core.settings.save({ ...DEFAULTS, requireConsent: false }, 0);
  await core.accounts.create({
    channel: 'rcs',
    provider: 'twilio',
    name: 'RCS',
    config: { ...CREDS.twilio, messagingServiceSid: SERVICE },
  });
  await core.accounts.create({ channel: 'sms', provider: 'seven', name: 'SMS', config: CREDS.seven });
  await core.compositions.create({
    key: 'ask',
    language: 'en',
    name: 'Ask',
    channels: ['rcs', 'sms'],
    message: { text: 'Coming?', answers: { kind: 'buttons', options: [{ title: 'Yes', payload: 'yes' }] } },
  });
  const [rcs] = await core.templates.list({ channel: 'rcs' });
  await core.templates.submitToTwilio(rcs.id, (await core.accounts.list())[0].id);
  await core.sender.send({ to: SANDBOX_NUMBERS.noReceipt, template: 'ask', fallbackAfterMinutes: 1 });
  await core.outbox.run();
  clock.t += MINUTE;
  await core.outbox.run();
  assert.deepEqual(path(await core.knex('mg_messages').orderBy('id')), [
    ['rcs', 'sent'],
    ['sms', 'sent'],
  ]);
  const answer = await core.simulateInbound({ to: SANDBOX_NUMBERS.noReceipt, channel: 'sms', text: '1' });
  assert.equal(answer.buttonPayload, 'yes');
});
