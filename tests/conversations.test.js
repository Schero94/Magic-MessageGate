'use strict';

/** 1.6: the inbox as a messenger - conversation list, pages, done, what the admin API shows to whom. */
const test = require('node:test');
const assert = require('node:assert/strict');

const plugin = require('../server/src');
const { startFakeProviders } = require('./helpers/fake-providers');
const { scenario } = require('./helpers/scenario');
const { checkConversations } = require('./helpers/conversation-cases');
const { PHONE } = require('./helpers/core');
const { fakeStrapi, makeCtx } = require('./helpers/strapi');

let fake;
test.before(async () => {
  fake = await startFakeProviders();
});
test.after(() => fake.close());
test.beforeEach(() => fake.reset());

const as = (...actions) => ({
  userAbility: { can: (id) => actions.includes(id.replace('plugin::magic-messagegate.', '')) },
});

test('conversations: order, preview, counts, filters, done and pages', async () => {
  await checkConversations(await scenario(fake));
});

test('conversations: text that is not kept never comes from the send payload', async () => {
  const core = await scenario(fake);
  await core.inbound.record({
    provider: 'meta',
    providerMessageId: 'code-1',
    channel: 'sms',
    contact: core.contact,
    kind: 'text',
    text: 'Hi',
    at: core.clock.t,
  });
  await core.templates.create({
    key: 'login_code',
    channel: 'sms',
    language: 'de',
    name: 'Login code',
    content: { text: 'Code {{code}}' },
  });
  core.advance(1000);
  // Still queued, so the send payload holds the code.
  await core.sender.send({
    to: PHONE,
    channel: 'sms',
    template: 'login_code',
    language: 'de',
    variables: { code: '482913' },
    transactional: true,
  });
  const [row] = (await core.inbound.conversations()).results;
  assert.equal(row.last.templateKey, 'login_code');
  assert.equal(row.last.text, null);
  const history = await core.inbound.history(core.contact.document_id);
  assert.ok(!JSON.stringify([row, history]).includes('482913'));
});

test('admin API: conversations need inbox permissions, full numbers need contacts.read', async () => {
  const strapi = await fakeStrapi({ providers: { mode: 'sandbox' } });
  const admin = plugin.controllers.admin({ strapi });
  const call = async (action, input) => {
    const ctx = makeCtx(input);
    await admin[action](ctx);
    return ctx;
  };
  const wa = await strapi.core.simulateInbound({ to: PHONE, text: 'One' });
  await strapi.core.simulateInbound({ to: PHONE, text: 'Two' });

  const limited = await call('listConversations', { state: as() });
  assert.ok(!JSON.stringify(limited.body).includes(PHONE));
  const [row] = limited.body.data.results;
  assert.equal(row.unread, 2);
  const full = await call('listConversations', {
    query: { phone: '0151 23456789', unread: 'true', limit: '5' },
    state: as('contacts.read'),
  });
  assert.equal(full.body.data.results[0].contact.phone, PHONE);

  // Opening tells where the unread messages start, once.
  const params = { id: row.contactId };
  const opened = (await call('conversation', { params, state: as() })).body.data;
  assert.equal(opened.unreadFrom, wa.id);
  assert.equal(opened.contact.phone, undefined);
  assert.equal(opened.hasMore, false);
  assert.equal(opened.open, 2);
  assert.deepEqual(opened.newestInbound, {
    id: opened.items.at(-1).id,
    channel: 'whatsapp',
    at: opened.items.at(-1).at,
  });
  assert.equal((await call('conversation', { params, state: as() })).body.data.unreadFrom, null);
  assert.equal((await call('listConversations', { state: as() })).body.data.results[0].unread, 0);

  // An older page neither marks messages as read nor repeats the contact.
  await strapi.core.simulateInbound({ to: PHONE, text: 'Three' });
  const older = (await call('conversation', { params, query: { until: String(opened.items[0].at) }, state: as() })).body
    .data;
  assert.equal(older.contact, undefined);
  assert.equal(older.items[0].text, 'One');
  assert.equal((await call('listConversations', { state: as() })).body.data.results[0].unread, 1);

  const done = await call('conversationProcessed', { params, body: { upTo: opened.items.at(-1).at }, state: as() });
  assert.ok(done.body.data.processed >= 2);
  for (const [action, input, status] of [
    ['conversationProcessed', { params: { id: 'nothere00000' }, body: { upTo: 1 } }, 404],
    ['conversationProcessed', { params, body: {} }, 400],
    ['conversationProcessed', { params, body: { upTo: 1, all: true } }, 400],
    ['conversation', { params: { id: 'nothere00000' } }, 404],
    ['conversation', { params, query: { until: 'yesterday' } }, 400],
    ['listConversations', { query: { channel: 'fax' } }, 400],
    ['listConversations', { query: { limit: '5000' } }, 400],
  ])
    assert.equal((await call(action, { ...input, state: as() })).status, status, `${action} ${JSON.stringify(input)}`);

  const actionsOf = (method, path) =>
    plugin.routes.admin.routes
      .find((r) => r.method === method && r.path === path)
      .config.policies.flatMap((p) => p.config?.actions || []);
  assert.deepEqual(actionsOf('GET', '/conversations'), ['plugin::magic-messagegate.inbound.read']);
  assert.deepEqual(actionsOf('POST', '/conversations/:id/processed'), ['plugin::magic-messagegate.inbound.manage']);
});
