'use strict';

/** 1.5: message log - sent text, replies with their number, filters, export, Content API. */
const test = require('node:test');
const assert = require('node:assert/strict');

const plugin = require('../server/src');
const { startFakeProviders } = require('./helpers/fake-providers');
const { scenario } = require('./helpers/scenario');
const { PHONE, PHONE2, CREDS } = require('./helpers/core');
const { fakeStrapi, makeCtx } = require('./helpers/strapi');
const { DEFAULTS } = require('../server/src/core/settings');
const { signMeta } = require('../server/src/utils/signatures');
const { T, ensureSchema } = require('../server/src/store/schema');
const { isSensitive, telegramText } = require('../server/src/core/message-content');

let fake;
test.before(async () => {
  fake = await startFakeProviders();
});
test.after(() => fake.close());
test.beforeEach(() => fake.reset());

const send = (core, extra = {}) =>
  core.sender.send({ to: PHONE, template: 'order_shipped', language: 'de', variables: core.vars, ...extra });

/** Records an inbound message as the webhook parsers do. */
const inbound = (core, extra = {}) =>
  core.inbound.record({
    provider: 'meta',
    providerMessageId: `in-${Math.random()}`,
    channel: 'whatsapp',
    contact: core.contact,
    kind: 'text',
    text: 'Passt, danke!',
    at: core.clock.t,
    ...extra,
  });

const internalAccount = (core, account) => core.accounts.getRow(account.id);

test('log: the sent text survives delivery, sealed at rest, and is dropped on discard and erasure', async () => {
  const core = await scenario(fake);
  const { id } = await send(core);
  await core.drain();
  const row = await core.outbox.getRow(id);
  await core.outbox.applyProviderStatus({ providerMessageId: row.provider_message_id, status: 'delivered' });
  const raw = await core.outbox.getRow(id);
  assert.equal(raw.payload_sealed, null, 'the send payload still goes away on delivery');
  assert.ok(raw.content_sealed && !raw.content_sealed.includes('Ana'));
  const entry = await core.messageLog.get(id);
  assert.equal(entry.content.text, 'Hallo Ana, Bestellung A-1 ist unterwegs.');
  assert.equal(entry.account.name, 'meta synthetic');
  assert.equal(entry.recipient.phone, undefined, 'numbers are masked unless the caller asks');
  assert.deepEqual(entry.replies, { count: 0, lastAt: null, items: [] });

  const history = await core.inbound.history(core.contact.document_id);
  assert.equal(history.items[0].text, 'Hallo Ana, Bestellung A-1 ist unterwegs.');
  const data = await core.exportContact(core.contact.document_id);
  assert.equal(data.messages[0].text, 'Hallo Ana, Bestellung A-1 ist unterwegs.');
  assert.equal(data.messages[0].content_sealed, undefined);

  const queued = await send(core, { idempotencyKey: 'x' });
  await core.outbox.discard(queued.id);
  assert.equal((await core.outbox.getRow(queued.id)).content_sealed, null);
  await core.eraseContact(core.contact.document_id);
  assert.equal((await core.outbox.getRow(id)).content_sealed, null);
});

test('log: nothing is kept when switched off, for logText false and for one-time codes', async () => {
  const off = await scenario(fake, { settings: { retention: { ...DEFAULTS.retention, storeText: false } } });
  assert.equal((await off.outbox.getRow((await send(off)).id)).content_sealed, null);

  const core = await scenario(fake);
  assert.equal((await core.outbox.getRow((await send(core, { logText: false })).id)).content_sealed, null);
  // The login code of the README: an SMS template, no authentication category.
  await core.templates.create({
    key: 'sign_in',
    channel: 'sms',
    language: 'de',
    name: 'Sign in',
    content: { text: 'Code {{code}}' },
  });
  const login = { template: 'sign_in', channel: 'sms', variables: { code: '482913' }, transactional: true };
  assert.equal((await core.outbox.getRow((await send(core, login)).id)).content_sealed, null);
  await core.templates.create({
    key: 'welcome',
    channel: 'sms',
    language: 'de',
    name: 'Welcome',
    content: { text: 'Code {{value}}' },
  });
  const sms = { template: 'welcome', channel: 'sms', variables: { value: '123456' } };
  assert.ok((await core.outbox.getRow((await send(core, sms)).id)).content_sealed);
  // The same key as a WhatsApp authentication template: the SMS fallback carries the code.
  await core.knex(T.templates).insert({
    document_id: 'authtemplate000000000000',
    key: 'welcome',
    channel: 'whatsapp',
    language: 'de',
    name: 'Welcome',
    category: 'AUTHENTICATION',
    content: '{}',
    variables: '[]',
    created_at: 1,
    updated_at: 1,
  });
  assert.equal((await core.outbox.getRow((await send(core, sms)).id)).content_sealed, null);

  for (const name of ['otp', 'login_otp', 'pin', 'password', 'verification_code', 'code'])
    assert.equal(isSensitive({ variables: [{ name }] }), true, name);
  for (const name of ['pin_board', 'order', 'voucher_code', 'opinion'])
    assert.equal(isSensitive({ variables: [{ name }] }), name === 'pin_board', name);
  for (const [key, secret] of Object.entries({ login_code: true, mfa: true, order_shipped: false, postcode: false }))
    assert.equal(isSensitive({ key, variables: [{ name: 'value' }] }), secret, key);
  assert.equal(telegramText('<b>Hi</b> &lt;3 &amp;amp;'), 'Hi <3 &amp;');
});

test('replies: quoted answers win; without a quote the last message of that account in the window counts', async () => {
  const core = await scenario(fake);
  const account = await internalAccount(core, core.wa);
  const first = await send(core);
  await core.drain();
  core.advance(60_000);
  const second = await send(core);
  await core.drain();
  core.advance(60_000);
  const wamid = (await core.outbox.getRow(first.id)).provider_message_id;

  const quoted = await inbound(core, { account, replyProviderId: wamid });
  const recent = await inbound(core, { account, text: 'Noch eine Frage' });
  assert.equal((await core.inbound.get(quoted.document_id)).replyMatch, 'quoted');
  const dto = await core.inbound.get(recent.document_id);
  assert.equal(dto.replyTo, second.id);
  assert.equal(dto.replyMatch, 'recent');
  assert.equal(dto.repliedMessage.text, 'Hallo Ana, Bestellung A-1 ist unterwegs.');
  assert.equal(dto.account.name, 'meta synthetic');
  const event = core.events.filter((e) => e.name === 'messagegate.message.received').at(-1);
  assert.equal(event.payload.replyMatch, 'recent');

  // Another business number: the chat there never saw our message.
  const other = await inbound(core, { account: await internalAccount(core, core.sms) });
  assert.equal(other.reply_to_message_id, null);
  // A late webhook does not answer a message that was sent afterwards.
  const late = await inbound(core, { account, at: core.clock.t - 90_000 });
  assert.equal((await core.inbound.get(late.document_id)).replyTo, first.id);
  // Outside the reply window.
  core.advance(73 * 3_600_000);
  assert.equal((await inbound(core, { account })).reply_to_message_id, null);

  const entry = await core.messageLog.get(first.id, { revealPhone: true });
  assert.equal(entry.replies.count, 2);
  assert.deepEqual(
    entry.replies.items.map((r) => r.replyMatch),
    ['recent', 'quoted']
  );
  assert.equal(entry.replies.items[0].contact.phone, PHONE);
});

test('replies: a signed WhatsApp webhook without context is linked to our last message', async () => {
  const core = await scenario(fake);
  const { id } = await send(core);
  await core.drain();
  const body = {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '9876543210',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: '1234567890' },
              messages: [
                { from: PHONE.slice(1), id: 'wamid.R1', timestamp: '1800000000', type: 'text', text: { body: 'Ok' } },
              ],
            },
          },
        ],
      },
    ],
  };
  const rawBody = Buffer.from(JSON.stringify(body));
  const headers = { 'x-hub-signature-256': signMeta(rawBody, CREDS.meta.appSecret) };
  await core.webhooks.meta(await internalAccount(core, core.wa), { headers, rawBody, body });
  assert.equal((await core.messageLog.get(id)).replies.items[0].text, 'Ok');
});

test('log filters, export and analytics count messages with replies', async () => {
  const core = await scenario(fake);
  const { row: other } = await core.contacts.upsertByPhone(PHONE2, { country: 'DE' });
  await core.contacts.setConsent(other.id, 'whatsapp', 'granted', 'test');
  const answered = await send(core);
  const silent = await send(core, { to: PHONE2 });
  await core.drain();
  const account = await internalAccount(core, core.wa);
  await inbound(core, { account });
  core.advance(1000);
  await inbound(core, { account, kind: 'button', text: undefined, buttonTitle: 'Ja', buttonPayload: 'yes' });
  const queued = await send(core, { to: PHONE2 });

  const ids = async (query) => (await core.messageLog.list(query)).results.map((m) => m.id);
  assert.deepEqual(await ids({ replied: true }), [answered.id]);
  assert.deepEqual(await ids({ replied: false }), [silent.id], 'a queued message is not "unanswered"');
  assert.deepEqual(await ids({ contactId: other.document_id }), [queued.id, silent.id]);
  assert.deepEqual(await ids({ contactId: 'unknown' }), []);
  assert.deepEqual(await ids({ phone: '0151 23456789', country: 'DE' }), [answered.id]);
  assert.equal((await core.inbound.list({ replyTo: answered.id })).pagination.total, 2);
  assert.equal((await core.inbound.list({ phone: PHONE2 })).pagination.total, 0);

  const out = await core.messageLog.export({}, { revealPhone: true, withReplies: true });
  assert.equal(out.total, 3);
  assert.equal(out.truncated, false);
  const line = out.results.find((m) => m.id === answered.id);
  assert.equal(line.recipient.phone, PHONE);
  assert.equal(line.replies.count, 2);
  assert.equal(line.replies.lastText, 'Ja');

  const stats = await core.analytics.summary({});
  assert.equal(stats.totals.replied, 1, 'messages with a reply, not replies');
  assert.equal(stats.totals.replyRate, 50);
  assert.equal(stats.byChannel[0].replied, 1);
  assert.equal(stats.byTemplate[0].replied, 1);
  const templates = await core.templates.list({ search: 'SHIPPED' }, await core.analytics.templateUsage());
  const wa = templates.find((t) => t.channel === 'whatsapp');
  assert.deepEqual([wa.usage.sent, wa.usage.replied], [2, 1]);
  assert.equal(templates.find((t) => t.channel === 'sms').usage.sent, 0);
});

/** Sandbox host with one answered message. */
async function sandboxHost() {
  const strapi = await fakeStrapi({ providers: { mode: 'sandbox' } });
  const { core } = strapi;
  await core.settings.save({ ...DEFAULTS, requireConsent: false }, 0);
  await core.accounts.create({ channel: 'sms', provider: 'seven', name: 'SMS', config: CREDS.seven });
  await core.templates.create({
    key: 'hello',
    channel: 'sms',
    language: 'en',
    name: 'Hello',
    content: { text: 'Hello {{name}}' },
  });
  const message = await core.sender.send({ to: PHONE, channel: 'sms', template: 'hello', variables: { name: 'Ana' } });
  await core.outbox.tick();
  await core.simulateInbound({ to: PHONE, channel: 'sms', text: 'Hi back' });
  return { strapi, message };
}

test('admin: full numbers need contacts.read, reply texts need inbound.read, on the server', async () => {
  const { strapi, message } = await sandboxHost();
  const admin = plugin.controllers.admin({ strapi });
  const as = (...actions) => ({
    userAbility: { can: (id) => actions.includes(id.replace('plugin::magic-messagegate.', '')) },
  });
  const detail = async (...actions) => {
    const ctx = makeCtx({ params: { id: message.id }, state: as(...actions) });
    await admin.getMessage(ctx);
    return ctx.body.data;
  };
  const limited = await detail('messages.read');
  assert.equal(limited.recipient.phone, undefined);
  assert.equal(limited.replies.count, 1);
  assert.equal(limited.replies.items, undefined);
  const full = await detail('messages.read', 'contacts.read', 'inbound.read');
  assert.equal(full.recipient.phone, PHONE);
  assert.equal(full.replies.items[0].text, 'Hi back');

  const list = makeCtx({ query: { replied: 'true', phone: '0151 23456789' }, state: as('contacts.read') });
  await admin.listMessages(list);
  assert.equal(list.body.data.results[0].recipient.phone, PHONE);
  const file = makeCtx({ query: {}, state: as() });
  await admin.exportMessages(file);
  assert.equal(file.body.data.results[0].replies.lastText, undefined);
  assert.ok(!JSON.stringify(file.body).includes(PHONE));
  const inbox = makeCtx({ query: {}, state: as() });
  await admin.listInbound(inbox);
  assert.ok(!JSON.stringify(inbox.body).includes(PHONE));
  const bad = makeCtx({ query: { replied: 'maybe' }, state: as() });
  await admin.listMessages(bad);
  assert.equal(bad.status, 400);

  const route = plugin.routes.admin.routes.find((r) => r.path === '/messages/export');
  assert.deepEqual(route.config.policies[1].config.actions, [
    'plugin::magic-messagegate.messages.read',
    'plugin::magic-messagegate.contacts.export',
  ]);
  const paths = plugin.routes.admin.routes.map((r) => `${r.method} ${r.path}`);
  assert.ok(paths.indexOf('GET /messages/export') < paths.indexOf('GET /messages/:id'));
});

test('Content API: the message log and replies have their own controller and refuse other callers', async () => {
  const { strapi, message } = await sandboxHost();
  const api = plugin.controllers['log-api']({ strapi });
  const token = { auth: { strategy: { name: 'content-api-token' }, credentials: { id: 9 } } };

  const list = makeCtx({ query: { template: 'hello', replied: 'true' }, state: token });
  await api.list(list);
  assert.equal(list.status, 200);
  const [entry] = list.body.data.results;
  assert.equal(entry.id, message.id);
  assert.equal(entry.text, 'Hello Ana');
  assert.equal(entry.recipient.phone, PHONE);
  assert.equal(entry.replies.count, 1);
  assert.equal(entry.account.name, 'SMS');

  const replies = makeCtx({ params: { id: message.id }, state: token });
  await api.replies(replies);
  assert.equal(replies.body.data.message.id, message.id);
  assert.equal(replies.body.data.replies[0].text, 'Hi back');
  assert.equal(replies.body.data.replies[0].contact.phone, PHONE);

  const missing = makeCtx({ params: { id: 'nothere00000' }, state: token });
  await api.replies(missing);
  assert.equal(missing.status, 404);
  const invalid = makeCtx({ query: { status: 'gone' }, state: token });
  await api.list(invalid);
  assert.equal(invalid.status, 400);
  for (const state of [{}, { auth: { strategy: { name: 'users-permissions' }, credentials: { id: 3 } } }]) {
    const ctx = makeCtx({ state });
    await api.list(ctx);
    assert.equal(ctx.status, 403);
  }
});

test('schema: an upgrade adds the log columns and the reply index once', async () => {
  const core = await scenario(fake);
  await core.knex.schema.alterTable(T.inbound, (t) => t.dropIndex([], 'mg_inbound_reply_idx'));
  await core.knex.schema.alterTable(T.messages, (t) => t.dropColumn('content_sealed'));
  await core.knex(T.meta).where('meta_key', 'schema_version').update({ meta_value: '3' });
  await ensureSchema(core.knex);
  await ensureSchema(core.knex);
  assert.ok(await core.knex.schema.hasColumn(T.messages, 'content_sealed'));
  const [index] = await core.knex('sqlite_master').where({ type: 'index', name: 'mg_inbound_reply_idx' });
  assert.ok(index);
});
