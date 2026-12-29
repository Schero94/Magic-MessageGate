'use strict';

const assert = require('node:assert/strict');

const { PHONE, PHONE2 } = require('./core');

const HOUR = 3_600_000;

/**
 * Conversation list on a real database. SQLite and PostgreSQL run the same
 * steps, because sums, `IN` lists and times come back in different types.
 *
 * @param {object} core - Core from `scenario()`.
 * @returns {Promise<void>}
 */
async function checkConversations(core) {
  let n = 0;
  const wrote = (contact, text, extra = {}) =>
    core.inbound.record({
      provider: 'meta',
      providerMessageId: `cv-${(n += 1)}`,
      channel: 'whatsapp',
      contact,
      kind: 'text',
      text,
      at: core.clock.t,
      ...extra,
    });
  const list = async (query, options) => (await core.inbound.conversations(query, options)).results;

  const ana = core.contact;
  const ben = (await core.contacts.upsertByPhone(PHONE2)).row;
  const silent = (await core.contacts.upsertByPhone('+4915550100300')).row;
  await core.contacts.setConsent(silent.id, 'whatsapp', 'granted', 'test');

  // A contact that never wrote is in the message log, not in the inbox.
  await core.sender.send({
    contactId: silent.document_id,
    template: 'order_shipped',
    language: 'de',
    variables: core.vars,
  });
  assert.deepEqual(await core.inbound.conversations(), { results: [], hasMore: false });

  await wrote(ana, 'First question');
  core.advance(HOUR);
  await wrote(ana, 'Second question');
  core.advance(HOUR);
  await wrote(ben, 'By SMS', { channel: 'sms' });
  core.advance(HOUR);

  let rows = await list();
  assert.deepEqual(
    rows.map((r) => [r.contactId, r.unread, r.open, r.last.direction, r.last.text]),
    [
      [ben.document_id, 1, 1, 'inbound', 'By SMS'],
      [ana.document_id, 2, 2, 'inbound', 'Second question'],
    ]
  );
  assert.equal(rows[0].last.at, core.clock.t - HOUR);
  assert.ok(!JSON.stringify(rows).includes(PHONE) && !JSON.stringify(rows).includes(PHONE2), 'masked by default');
  assert.equal((await list({}, { revealPhone: true }))[1].contact.phone, PHONE);

  // Our own message moves the conversation up and becomes its preview.
  await core.sender.send({ to: PHONE, template: 'order_shipped', language: 'de', variables: core.vars });
  await core.drain();
  rows = await list();
  assert.equal(rows[0].contactId, ana.document_id);
  assert.deepEqual(
    [rows[0].last.direction, rows[0].last.status, rows[0].last.text],
    ['outbound', 'sent', 'Hallo Ana, Bestellung A-1 ist unterwegs.']
  );

  // Pages and filters; the counts always cover the whole conversation.
  assert.deepEqual(await core.inbound.conversations({ limit: 1 }).then((p) => [p.results.length, p.hasMore]), [
    1,
    true,
  ]);
  core.advance(HOUR);
  await wrote(ana, 'Third, by SMS', { channel: 'sms' });
  assert.deepEqual(
    (await list({ channel: 'whatsapp' })).map((r) => [r.contactId, r.unread, r.last.channel]),
    [[ana.document_id, 3, 'sms']]
  );
  assert.equal((await list({ channel: 'telegram' })).length, 0);
  assert.deepEqual(
    (await list({ phone: PHONE2 })).map((r) => r.contactId),
    [ben.document_id]
  );
  assert.equal((await list({ phone: '+4915550199999' })).length, 0);

  // Reading and finishing are separate steps.
  assert.ok(await core.inbound.firstUnseen(ana.id));
  await core.inbound.markSeen(ana.id);
  assert.equal(await core.inbound.firstUnseen(ana.id), null);
  assert.deepEqual(
    (await list({ unread: true })).map((r) => r.contactId),
    [ben.document_id]
  );
  assert.equal((await list({ open: true })).length, 2);
  const seenUpTo = core.clock.t;
  core.advance(1000);
  await wrote(ana, 'Written while the admin clicked');
  assert.deepEqual(await core.inbound.markConversationProcessed(ana.id, seenUpTo), { processed: 3 });
  assert.deepEqual(await core.inbound.markConversationProcessed(ana.id, seenUpTo), { processed: 0 });
  assert.equal((await list({ phone: PHONE }))[0].open, 1, 'a message the admin had not seen stays open');
  await core.inbound.markConversationProcessed(ana.id, core.clock.t);
  assert.deepEqual(
    (await list({ open: true })).map((r) => r.contactId),
    [ben.document_id]
  );

  // The answered message is named even when it is older than the page.
  const first = await core.sender.send({ to: PHONE, template: 'order_shipped', language: 'de', variables: core.vars });
  await core.drain();
  const providerId = (await core.outbox.getRow(first.id)).provider_message_id;
  core.advance(1000);
  await wrote(ana, 'About that order', { replyProviderId: providerId });
  const [answer] = (await core.inbound.history(ana.document_id, { limit: 1 })).items;
  assert.deepEqual([answer.text, answer.replyTo, answer.replyMatch], ['About that order', first.id, 'quoted']);

  // A message that arrives while the conversation loads stays unread.
  await core.inbound.markSeen(ana.id, core.clock.t - 1);
  assert.equal(await core.inbound.firstUnseen(ana.id), answer.id);
  await core.inbound.markSeen(ana.id, core.clock.t);
  assert.equal(await core.inbound.firstUnseen(ana.id), null);

  // Pages of one conversation: every message once, also at equal times.
  for (let i = 0; i < 25; i += 1) {
    if (i % 5 === 0) core.advance(1000);
    await wrote(ben, `Message ${i}`, { channel: 'sms' });
  }
  const all = (await core.inbound.history(ben.document_id, { limit: 200 })).items;
  assert.equal(all.length, 26);
  assert.deepEqual(
    all.slice(1).map((i) => i.text),
    Array.from({ length: 25 }, (_, i) => `Message ${i}`)
  );
  let page = await core.inbound.history(ben.document_id, { limit: 10 });
  assert.equal(page.hasMore, true);
  const ids = new Set(page.items.map((i) => i.id));
  while (page.hasMore) {
    page = await core.inbound.history(ben.document_id, { limit: 10, until: page.items[0].at });
    for (const item of page.items) ids.add(item.id);
  }
  assert.equal(ids.size, 26);
}

module.exports = { checkConversations };
