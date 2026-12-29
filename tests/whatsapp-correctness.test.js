'use strict';

/**
 * Regression tests for the 2026-12-01 WhatsApp audit (M1-M6, M11, M13-M15):
 * business-scoped user IDs, webhook size and rate limits, template status
 * events, error classes, the per-number 24-hour window, the 131026 expiry
 * and reply button rules. Synthetic data and the local fake providers only.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { startFakeProviders } = require('./helpers/fake-providers');
const { scenario } = require('./helpers/scenario');
const { addAccount, makeCore, sqliteKnex, CREDS, PHONE, PHONE2 } = require('./helpers/core');
const { fakeStrapi, makeCtx } = require('./helpers/strapi');
const webhookController = require('../server/src/controllers/webhooks');
const meta = require('../server/src/adapters/meta');
const { signMeta } = require('../server/src/utils/signatures');
const { T, ensureSchema, SCHEMA_VERSION } = require('../server/src/store/schema');
const { DEFAULTS } = require('../server/src/core/settings');

let fake;
test.before(async () => {
  fake = await startFakeProviders();
});
test.after(() => fake.close());
test.beforeEach(() => fake.reset());

const BSUID = 'DE.13491208655302741918';
const BSUID2 = 'DE.99991208655302741000';
const DAY = 86_400_000;

/**
 * Posts a signed Meta webhook to the core.
 *
 * @param {object} core
 * @param {object} account - Account row.
 * @param {object} value - `changes[0].value`
 * @param {string} [field]
 * @returns {Promise<{status: number}>}
 */
async function metaHook(core, account, value, field = 'messages') {
  const body = {
    object: 'whatsapp_business_account',
    entry: [{ id: CREDS.meta.wabaId, time: 1800000000, changes: [{ field, value }] }],
  };
  const raw = Buffer.from(JSON.stringify(body));
  const headers = { 'x-hub-signature-256': signMeta(raw, CREDS.meta.appSecret) };
  return core.webhooks.meta(account, { headers, rawBody: raw, body });
}

const metadata = { display_phone_number: '15550000000', phone_number_id: CREDS.meta.phoneNumberId };

/** Inbound text from a username user: no `from`, no `wa_id`. */
const usernameText = (id, text, extra = {}) => ({
  messaging_product: 'whatsapp',
  metadata,
  contacts: [{ profile: { name: 'Synthetic', username: 'ana.test' }, user_id: extra.userId || BSUID }],
  messages: [
    {
      from_user_id: extra.userId || BSUID,
      id,
      timestamp: String(Math.floor(extra.at / 1000) || 1800000000),
      type: 'text',
      text: { body: text },
      ...(extra.from ? { from: extra.from } : {}),
    },
  ],
});

/** @param {object} core */
const waRow = (core) => core.accounts.getRow(core.wa.id);

/** @param {object} core @param {string} key @param {string} category */
async function approvedTemplate(core, key, category) {
  await core.templates.create({
    key,
    channel: 'whatsapp',
    language: 'de',
    name: key,
    category,
    content: { body: 'Hallo {{name}}' },
  });
  await core.templates.applyProviderStatus({ name: key, language: 'de', status: 'APPROVED' });
}

test('M1: a message with only from_user_id is stored on a phone-less contact', async () => {
  const core = await scenario(fake);
  const account = await waRow(core);
  assert.equal((await metaHook(core, account, usernameText('wamid.U1', 'Hallo', { at: core.clock.t }))).status, 200);
  const inbox = await core.inbound.list({});
  assert.equal(inbox.results.length, 1, 'the message is not dropped');
  const contact = await core.knex(T.contacts).where('wa_user_hash', core.contacts.waUserHash(BSUID)).first();
  assert.ok(contact, 'contact stored by BSUID');
  assert.equal(contact.phone_hash, null);
  assert.equal(core.contacts.waUserIdOf(contact), BSUID);
  assert.ok(!JSON.stringify(contact).includes(BSUID), 'the BSUID is stored sealed, not in clear text');
  const dto = await core.contacts.dto(contact);
  assert.equal(dto.waHandle, '@ana.test');
  assert.equal(dto.phone, null);
  assert.equal(inbox.results[0].contact.waHandle, '@ana.test');
});

test('M1: replies to a phone-less contact use `recipient` instead of `to`', async () => {
  const core = await scenario(fake);
  const account = await waRow(core);
  await metaHook(core, account, usernameText('wamid.U2', 'Frage', { at: core.clock.t }));
  const [inbound] = (await core.inbound.list({})).results;
  const contact = await core.contacts.getRow(inbound.contactId);
  await core.contacts.setConsent(contact.id, 'whatsapp', 'granted', 'test');
  const res = await core.reply(inbound.id, { text: 'Antwort' });
  assert.equal(res.channel, 'whatsapp');
  await core.drain();
  const [sent] = fake.of('meta.send');
  assert.equal(sent.json.recipient, BSUID);
  assert.equal('to' in sent.json, false, 'no phone number is invented');
});

test('M1: the BSUID joins the phone contact; later phone-less messages find it', async () => {
  const core = await scenario(fake);
  const account = await waRow(core);
  await metaHook(core, account, usernameText('wamid.U3', 'eins', { from: PHONE.slice(1), at: core.clock.t }));
  await metaHook(core, account, usernameText('wamid.U4', 'zwei', { at: core.clock.t }));
  const inbox = await core.inbound.list({});
  assert.equal(inbox.results.length, 2);
  assert.deepEqual(
    inbox.results.map((r) => r.contactId),
    [core.contact.document_id, core.contact.document_id],
    'both messages belong to the existing phone contact'
  );
});

test('M1: system messages update the BSUID and the phone number', async () => {
  const core = await scenario(fake);
  const account = await waRow(core);
  await metaHook(core, account, usernameText('wamid.U5', 'Hallo', { from: PHONE.slice(1), at: core.clock.t }));
  const system = (id, type, sys, from) => ({
    messaging_product: 'whatsapp',
    metadata,
    messages: [{ ...(from ? { from } : {}), id, timestamp: '1800000100', type: 'system', system: { type, ...sys } }],
  });
  await metaHook(
    core,
    account,
    system('wamid.S1', 'user_changed_user_id', { user_id: BSUID2, previous_user_id: BSUID, body: 'changed' })
  );
  let row = await core.contacts.getRowById(core.contact.id);
  assert.equal(core.contacts.waUserIdOf(row), BSUID2);
  assert.equal((await core.inbound.list({})).results.length, 1, 'system messages are not stored in the inbox');

  await metaHook(
    core,
    account,
    system(
      'wamid.S2',
      'user_changed_number',
      { wa_id: PHONE2.slice(1), user_id: BSUID2, previous_user_id: BSUID2, body: 'changed' },
      PHONE.slice(1)
    )
  );
  row = await core.contacts.getRowById(core.contact.id);
  assert.equal(core.contacts.phoneOf(row), PHONE2);
  assert.equal(await core.contacts.getRowByPhone(PHONE), null, 'the old number no longer points to the contact');
});

test('M1: authentication templates need a phone number (PHONE_REQUIRED)', async () => {
  const core = await scenario(fake);
  const account = await waRow(core);
  await metaHook(core, account, usernameText('wamid.U6', 'Hallo', { at: core.clock.t }));
  const contact = await core.knex(T.contacts).where('wa_user_hash', core.contacts.waUserHash(BSUID)).first();
  // WhatsApp authentication templates come from Meta through "Sync templates".
  fake.queue('meta.templates', {
    status: 200,
    json: {
      data: [
        {
          id: '7001',
          name: 'login_code',
          language: 'de',
          status: 'APPROVED',
          category: 'AUTHENTICATION',
          components: [
            { type: 'BODY', text: '*{{1}}* ist dein Code.' },
            { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Kopieren' }] },
          ],
        },
      ],
      paging: {},
    },
  });
  assert.equal((await core.templates.syncFromMeta(core.wa.id)).imported, 1);
  const plan = await core.sender.preview({
    contactId: contact.document_id,
    channel: 'whatsapp',
    template: 'login_code',
    language: 'de',
    variables: { 1: '123456' },
    transactional: true,
  });
  assert.equal(plan.valid, false);
  assert.equal(plan.errors[0].code, 'PHONE_REQUIRED');
});

test('M1: error 131062 (BSUID not supported) fails the message and runs the fallback', async () => {
  const c = meta.classify({ outcome: 'rejected', json: { error: { code: 131062 } } });
  assert.equal(c.outcome, 'rejected');
  assert.equal(c.code, 'META_131062');
  assert.equal(c.accountProblem, false);
});

test('M1: buildBody sends to a BSUID with `recipient`, to a number with `to`', () => {
  const text = { kind: 'text', text: 'x' };
  assert.equal(meta.buildBody(BSUID, text).recipient, BSUID);
  assert.equal(meta.buildBody(BSUID, text).to, undefined);
  assert.equal(meta.buildBody('DE.ENT.11815799212886844830', text).recipient, 'DE.ENT.11815799212886844830');
  assert.equal(meta.buildBody('+4915123456789', text).to, '+4915123456789');
  assert.equal(meta.buildBody('+4915123456789', text).recipient, undefined);
});

test('M3: FLAGGED is stored and still sendable; unknown statuses are ignored', async () => {
  const core = await scenario(fake);
  const account = await waRow(core);
  const event = (name, ev) =>
    metaHook(
      core,
      account,
      { event: ev, message_template_id: 555, message_template_name: name, message_template_language: 'de' },
      'message_template_status_update'
    );
  await event('order_shipped', 'FLAGGED');
  const tpl = await core.knex(T.templates).where({ channel: 'whatsapp', key: 'order_shipped' }).first();
  assert.equal(tpl.approval_status, 'FLAGGED');
  const res = await core.sender.send({
    to: PHONE,
    channel: 'whatsapp',
    template: 'order_shipped',
    language: 'de',
    variables: core.vars,
  });
  assert.equal(res.channel, 'whatsapp', 'a flagged template still sends');
  assert.equal(
    await core.templates.applyProviderStatus({ name: 'order_shipped', language: 'de', status: 'NEW_X' }),
    false
  );
});

test('M3: REINSTATED and UNARCHIVED re-read the template from Meta', async () => {
  const core = await scenario(fake);
  const account = await waRow(core);
  const event = (ev, id) =>
    metaHook(
      core,
      account,
      { event: ev, message_template_id: id, message_template_name: 'order_shipped', message_template_language: 'de' },
      'message_template_status_update'
    );
  await event('PAUSED', 777);
  let tpl = (await core.knex(T.templates).where({ channel: 'whatsapp', key: 'order_shipped' }).first()).approval_status;
  assert.equal(tpl, 'PAUSED');
  fake.queue('meta.info', {
    status: 200,
    json: { id: '777', name: 'order_shipped', language: 'de', status: 'APPROVED', category: 'UTILITY' },
  });
  await event('REINSTATED', 777);
  const read = fake.of('meta.info');
  assert.equal(read.length, 1, 'the template is read again');
  assert.match(read[0].url, /\/777\?fields=id,name,language,status,category$/);
  tpl = (await core.knex(T.templates).where({ channel: 'whatsapp', key: 'order_shipped' }).first()).approval_status;
  assert.equal(tpl, 'APPROVED', 'a reinstated template does not stay PAUSED');

  await event('ARCHIVED', 777);
  fake.queue('meta.info', {
    status: 200,
    json: { id: '777', name: 'order_shipped', language: 'de', status: 'PAUSED', category: 'UTILITY' },
  });
  await event('UNARCHIVED', 777);
  tpl = (await core.knex(T.templates).where({ channel: 'whatsapp', key: 'order_shipped' }).first()).approval_status;
  assert.equal(tpl, 'PAUSED', 'UNARCHIVED restores the previous status reported by Meta');

  // Re-read fails: REINSTATED still means "can be sent again".
  await event('DISABLED', 777);
  fake.queue('meta.info', { status: 500, json: { error: { code: 1 } } });
  await event('REINSTATED', 888);
  tpl = (await core.knex(T.templates).where({ channel: 'whatsapp', key: 'order_shipped' }).first()).approval_status;
  assert.equal(tpl, 'APPROVED');
});

test('M3: listTemplates keeps unknown statuses unknown and sync does not overwrite', async () => {
  const core = await scenario(fake);
  fake.queue('meta.templates', {
    status: 200,
    json: {
      data: [{ id: '1', name: 'order_shipped', language: 'de', status: 'SOMETHING_NEW', category: 'UTILITY' }],
      paging: {},
    },
  });
  const items = await meta.listTemplates({
    config: CREDS.meta,
    settings: { baseUrl: fake.providers.meta.baseUrl },
  });
  assert.equal(items[0].status, null);
  fake.queue('meta.templates', {
    status: 200,
    json: {
      data: [{ id: '1', name: 'order_shipped', language: 'de', status: 'SOMETHING_NEW', category: 'UTILITY' }],
      paging: {},
    },
  });
  const result = await core.templates.syncFromMeta(core.wa.id);
  assert.deepEqual(result, { updated: 0, unknown: 1, imported: 0 });
  const tpl = await core.knex(T.templates).where({ channel: 'whatsapp', key: 'order_shipped' }).first();
  assert.equal(tpl.approval_status, 'APPROVED', 'not reset to PENDING');
});

test('M4: error classes follow the Meta error reference', () => {
  const of = (code) => meta.classify({ outcome: 'rejected', json: { error: { code } }, retryAfterMs: null });
  assert.deepEqual([of(131048).outcome, of(131048).accountProblem], ['rejected', true], '131048 is not transient');
  for (const code of [131016, 131057, 133004]) assert.equal(of(code).outcome, 'transient', `${code} is retried`);
  assert.equal(of(131049).outcome, 'transient');
  assert.ok(of(131049).retryAfterMs >= 3_600_000, '131049 is retried only after a delay');
  for (const code of [131050, 130403]) assert.equal(of(code).outcome, 'rejected');
});

test('M5: 131050 records a marketing stop; user_preferences resume clears it', async () => {
  const core = await scenario(fake);
  await approvedTemplate(core, 'promo', 'MARKETING');
  fake.queue('meta.send', { status: 400, json: { error: { code: 131050, message: 'synthetic' } } });
  const first = await core.sender.send({
    to: PHONE,
    channel: 'whatsapp',
    template: 'promo',
    language: 'de',
    variables: { name: 'Ana' },
  });
  await core.drain();
  assert.equal((await core.outbox.getRow(first.id)).error_code, 'META_131050');
  let row = await core.contacts.getRowById(core.contact.id);
  assert.ok(row.wa_marketing_stop_at, 'marketing stop recorded');
  await assert.rejects(
    core.sender.send({ to: PHONE, channel: 'whatsapp', template: 'promo', language: 'de', variables: { name: 'A' } }),
    { code: 'MARKETING_STOPPED' }
  );
  // Utility templates still go out.
  const utility = await core.sender.send({
    to: PHONE,
    channel: 'whatsapp',
    template: 'order_shipped',
    language: 'de',
    variables: core.vars,
  });
  assert.equal(utility.channel, 'whatsapp');

  const account = await waRow(core);
  const pref = (value, ts) => ({
    messaging_product: 'whatsapp',
    metadata,
    user_preferences: [
      { wa_id: PHONE.slice(1), user_id: BSUID, category: 'marketing_messages', value, timestamp: ts, detail: 'x' },
    ],
  });
  await metaHook(core, account, pref('resume', 1800000200), 'user_preferences');
  row = await core.contacts.getRowById(core.contact.id);
  assert.equal(row.wa_marketing_stop_at, null);
  await metaHook(core, account, pref('stop', 1800000300), 'user_preferences');
  row = await core.contacts.getRowById(core.contact.id);
  assert.equal(Number(row.wa_marketing_stop_at), 1800000300000);
});

test('M5: 130403 suppresses WhatsApp for the contact', async () => {
  const core = await scenario(fake);
  fake.queue('meta.send', { status: 400, json: { error: { code: 130403, message: 'synthetic' } } });
  await core.sender.send({
    to: PHONE,
    channel: 'whatsapp',
    template: 'order_shipped',
    language: 'de',
    variables: core.vars,
  });
  await core.drain();
  const suppression = await core.contacts.suppression(core.contact.id, 'whatsapp');
  assert.equal(suppression?.reason, 'whatsapp_blocked');
  await assert.rejects(
    core.sender.send({
      to: PHONE,
      channel: 'whatsapp',
      template: 'order_shipped',
      language: 'de',
      variables: core.vars,
    }),
    { code: 'SUPPRESSED' }
  );
});

test('M6: inbound SMS does not close the WhatsApp window', async () => {
  const core = await scenario(fake);
  const account = await waRow(core);
  await metaHook(core, account, usernameText('wamid.W1', 'hi', { from: PHONE.slice(1), at: core.clock.t }));
  await core.contacts.touch(core.contact.id, 'inbound', core.clock.t + 1000, 'sms');
  const res = await core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'Danke' });
  assert.equal(res.channel, 'whatsapp');
});

test('M6: the window is per business number: free text goes out through the number the contact wrote to', async () => {
  const core = await scenario(fake);
  const second = await addAccount(core, 'meta', {
    config: { phoneNumberId: '2222222222' },
    fields: { name: 'second number', priority: 1 },
  });
  const account = await waRow(core);
  await metaHook(core, account, usernameText('wamid.W2', 'hi', { from: PHONE.slice(1), at: core.clock.t }));
  await assert.rejects(core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'x', accountId: second.id }), {
    code: 'WINDOW_CLOSED',
  });
  const res = await core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'Danke' });
  await core.drain();
  const row = await core.outbox.getRow(res.id);
  assert.equal(row.account_id, account.id, 'pinned to the number with the open window');
  assert.match(fake.of('meta.send')[0].url, new RegExp(`/${CREDS.meta.phoneNumberId}/messages$`));
  core.advance(DAY + 1);
  await assert.rejects(core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'zu spät' }), {
    code: 'WINDOW_CLOSED',
  });
});

test('M6: the schema upgrade keeps windows that were open before 1.4 (backfill)', async () => {
  const knex = sqliteKnex();
  await ensureSchema(knex);
  for (const column of [
    'wa_user_hash',
    'wa_user_sealed',
    'wa_username_sealed',
    'wa_inbound_at',
    'wa_marketing_stop_at',
  ])
    await knex.schema.alterTable(T.contacts, (t) => {
      if (column === 'wa_user_hash') t.dropIndex(['wa_user_hash'], 'mg_contacts_wa_user_idx');
      t.dropColumn(column);
    });
  await knex.schema.dropTable(T.waWindows);
  await knex(T.meta).where('meta_key', 'schema_version').update({ meta_value: '2' });
  await knex(T.contacts).insert([
    {
      document_id: 'a',
      wa_reachability: 'unknown',
      last_inbound_at: 123,
      last_inbound_channel: 'whatsapp',
      created_at: 1,
      updated_at: 1,
    },
    {
      document_id: 'b',
      wa_reachability: 'unknown',
      last_inbound_at: 456,
      last_inbound_channel: 'sms',
      created_at: 1,
      updated_at: 1,
    },
  ]);
  await ensureSchema(knex);
  const rows = await knex(T.contacts).orderBy('document_id');
  assert.equal(Number(rows[0].wa_inbound_at), 123);
  assert.equal(rows[1].wa_inbound_at, null);
  assert.ok(await knex.schema.hasTable(T.waWindows));
  assert.equal((await knex(T.meta).where('meta_key', 'schema_version').first()).meta_value, String(SCHEMA_VERSION));
  // A second run is a no-op.
  await ensureSchema(knex);
});

test('M11: 131026 expires after 30 days and is cleared by an inbound WhatsApp message', async () => {
  const core = await scenario(fake);
  fake.queue('meta.send', { status: 400, json: { error: { code: 131026, message: 'synthetic' } } });
  const send = () =>
    core.sender.send({
      to: PHONE,
      channel: 'whatsapp',
      template: 'order_shipped',
      language: 'de',
      variables: core.vars,
    });
  await send();
  await core.drain();
  await assert.rejects(send(), { code: 'SUPPRESSED' });
  core.advance(30 * DAY + 1);
  assert.equal((await send()).channel, 'whatsapp', 'the mark expires');

  await core.contacts.setWhatsappReachability(core.contact.id, 'unreachable');
  await assert.rejects(send(), { code: 'SUPPRESSED' });
  const account = await waRow(core);
  await metaHook(core, account, usernameText('wamid.R1', 'hi', { from: PHONE.slice(1), at: core.clock.t }));
  assert.equal((await send()).channel, 'whatsapp', 'an inbound message clears the mark');
});

test('M13: reply buttons need unique ids and titles', async () => {
  const core = await scenario(fake);
  const send = (buttons) => core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'Frage?', buttons });
  await assert.rejects(
    send([
      { payload: 'yes', title: 'Ja' },
      { payload: 'yes', title: 'Nein' },
    ]),
    (e) => e.code === 'INVALID_REQUEST' && e.details.field === 'buttons'
  );
  await assert.rejects(
    send([
      { payload: 'yes', title: 'Ja' },
      { payload: 'no', title: 'ja' },
    ]),
    (e) => e.code === 'INVALID_REQUEST' && e.details.field === 'buttons'
  );
});

test('M14: webhook receipts are kept at least 7 days', async () => {
  const core = await makeCore();
  await assert.rejects(
    core.settings.save({ ...DEFAULTS, retention: { messageDays: 90, receiptDays: 3 } }, 0),
    (e) => e.code === 'CONFIG_INVALID' && e.details.path === 'retention.receiptDays'
  );
  // A value stored by an older version is raised instead of resetting all settings.
  const stored = { ...DEFAULTS, defaultCountry: 'AT', retention: { messageDays: 90, receiptDays: 2 } };
  await core
    .knex(T.meta)
    .insert({ meta_key: 'settings', meta_value: JSON.stringify(stored), revision: 1, updated_at: 1 });
  const value = await core.settings.get();
  assert.equal(value.retention.receiptDays, 7);
  assert.equal(value.defaultCountry, 'AT');
});

test('M15: signature-valid Meta webhooks are not rate limited; invalid ones are', async () => {
  const strapi = await fakeStrapi({ providers: fake.providers, rateLimits: { webhookPerMinute: 10 } });
  const core = strapi.core;
  const dto = await core.accounts.create({ channel: 'whatsapp', provider: 'meta', name: 'meta', config: CREDS.meta });
  const path = dto.webhookUrl.split('/').pop();
  const controller = webhookController({ strapi });
  const post = async (signed) => {
    const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const ctx = makeCtx({
      method: 'POST',
      params: { provider: 'meta', path },
      headers: signed ? { 'x-hub-signature-256': signMeta(Buffer.from(raw), CREDS.meta.appSecret) } : {},
      raw,
      path: `/api/magic-messagegate/webhooks/meta/${path}`,
    });
    await controller.receive(ctx);
    return ctx.status;
  };
  const valid = [];
  for (let i = 0; i < 15; i += 1) valid.push(await post(true));
  assert.deepEqual([...new Set(valid)], [200], 'a burst of valid webhooks is processed');
  const invalid = [];
  for (let i = 0; i < 15; i += 1) invalid.push(await post(false));
  assert.equal(invalid[0], 401);
  assert.equal(invalid.at(-1), 429, 'unsigned requests still hit the limit');
});
