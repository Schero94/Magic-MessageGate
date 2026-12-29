'use strict';

/**
 * WhatsApp through Twilio with several accounts, several numbers and the
 * limits Twilio has beside Meta. Each case once went wrong without a trace:
 * a lost text, a reply through the wrong number, a status of a foreign
 * account.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { startFakeProviders } = require('./helpers/fake-providers');
const { addAccount, CREDS, PHONE, PHONE2 } = require('./helpers/core');
const { NUMBER, OWNER, LOGIN, OTHER_LOGIN, MINUTE, inbound, vars, twilioSteps } = require('./helpers/twilio-whatsapp');

const OTHER_NUMBER = '+4930222222';
const HOUR = 60 * MINUTE;

let fake;
test.before(async () => {
  fake = await startFakeProviders();
});
test.after(() => fake.close());
test.beforeEach(() => fake.reset());

const { twilioAccount, decide, twilioOnly, template, approved, drain, hook } = twilioSteps(() => fake);

/** @param {object} core @param {string} id */
const dto = async (core, id) => core.templates.toDto(await core.templates.getRow(id));
/** @param {object} core @param {string} table */
const newest = (core, table) => core.knex(table).orderBy('id', 'desc').first();
/** @param {object} core @param {string} name @param {string} mime */
const file = (core, name, mime) =>
  core.files.add({
    mime,
    size: 20,
    ext: name.slice(name.lastIndexOf('.')),
    name,
    url: `https://cms.example.test/uploads/${name}`,
  });
/** Yes or no question as a message for WhatsApp. @param {string} kind */
const question = (kind) => ({
  key: 'appointment',
  language: 'de',
  name: 'Termin',
  channels: ['whatsapp'],
  message: {
    title: 'Termin',
    text: 'Termin absagen?',
    answers: {
      kind,
      options: [
        { title: 'Ja', payload: 'cancel_yes' },
        { title: 'Nein', payload: 'cancel_no' },
      ],
    },
  },
  variables: [],
});

test('files: text next to a PDF or video never goes to Twilio, where it would get lost', async () => {
  const core = await twilioOnly();
  await hook(core, core.twilio, inbound({ Body: 'Rechnung?' }));
  const pdf = file(core, 'invoice.pdf', 'application/pdf');
  const text = { to: PHONE, channel: 'whatsapp', text: 'Bitte bis Freitag zahlen' };
  for (const attachment of [{ fileId: pdf }, { fileId: file(core, 'howto.mp4', 'video/mp4') }]) {
    await assert.rejects(core.sender.send({ ...text, attachment }), (error) => {
      assert.equal(error.code, 'ATTACHMENT_UNSUPPORTED');
      assert.deepEqual(error.details, { reason: 'caption' });
      return true;
    });
    const preview = await core.sender.preview({ ...text, attachment });
    assert.deepEqual(preview.errors, [{ code: 'ATTACHMENT_UNSUPPORTED' }]);
  }
  assert.equal((await core.knex('mg_messages')).length, 0, 'refused before it is stored');

  // The picture keeps its caption, and the PDF goes out alone.
  await core.sender.send({ ...text, attachment: { fileId: file(core, 'car.png', 'image/png') } });
  await core.sender.send({ to: PHONE, channel: 'whatsapp', attachment: { fileId: pdf } });
  await drain(core);
  const [picture, document] = fake.of('twilio.send').map((r) => r.form);
  assert.equal(picture.Body, 'Bitte bis Freitag zahlen');
  assert.match(document.MediaUrl, /invoice\.pdf$/);
  assert.equal(document.Body, undefined);

  // With another channel in the chain the text and the file arrive there together.
  await addAccount(core, 'seven');
  const sent = await core.sender.send({ to: PHONE, text: 'Bitte bis Freitag zahlen', attachment: { fileId: pdf } });
  assert.equal(sent.channel, 'sms');
});

test('files: a message can be a file alone on every channel', async () => {
  const core = await twilioOnly();
  await addAccount(core, 'seven');
  await addAccount(core, 'telegram');
  await core.accounts.create({
    channel: 'rcs',
    provider: 'twilio',
    name: 'RCS',
    config: { ...LOGIN, messagingServiceSid: `MG${'c'.repeat(32)}` },
  });
  await core.contacts.consumeLinkToken(await core.contacts.createLinkToken(core.contact.id), '4711');
  const attachment = { fileId: file(core, 'plan.pdf', 'application/pdf') };
  for (const channel of ['telegram', 'rcs']) {
    await core.sender.send({ to: PHONE, channel, attachment });
    await drain(core);
  }
  const telegram = fake.of('telegram.sendDocument')[0].json;
  assert.match(telegram.document, /plan\.pdf$/);
  assert.equal('caption' in telegram, false);
  const rcs = fake.of('twilio.send')[0].form;
  assert.match(rcs.MediaUrl, /plan\.pdf$/);
  assert.equal('Body' in rcs, false);

  const preview = await core.sender.preview({ to: PHONE, channel: 'sms', attachment });
  assert.match(preview.payload.text, /^https:\/\/\S+$/, 'only the link, without an empty line before it');
  assert.equal(preview.preview, null);

  await core.sender.send({ to: PHONE, channel: 'sms', attachment });
  await drain(core);
  assert.match(fake.of('seven.send')[0].json?.text || fake.of('seven.send')[0].form?.text, /^https:\/\/\S+$/);
  const stored = await core.messageLog.get((await newest(core, 'mg_messages')).document_id);
  assert.equal(stored.content.text, null);
  assert.equal(stored.content.attachment.filename, 'plan.pdf');

  await assert.rejects(core.sender.send({ to: PHONE, channel: 'sms' }), { code: 'INVALID_REQUEST' });
  await assert.rejects(
    core.sender.send({ to: PHONE, channel: 'whatsapp', attachment, buttons: [{ title: 'Ok', payload: 'ok' }] }),
    { code: 'INVALID_REQUEST' }
  );
});

test('text: more than 1600 characters are refused when sending, or go to a channel that takes them', async () => {
  const core = await twilioOnly();
  await core.compositions.create({
    ...question('buttons'),
    key: 'long',
    message: { text: 'Hallo {{a}} {{b}}' },
    variables: [
      { name: 'a', maxLength: 1024 },
      { name: 'b', maxLength: 1024 },
    ],
  });
  await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
  const long = { to: PHONE, template: 'long', variables: { a: 'x'.repeat(1000), b: 'y'.repeat(1000) } };
  await assert.rejects(core.sender.send(long), (error) => {
    assert.equal(error.code, 'INVALID_REQUEST');
    assert.deepEqual(error.details, { field: 'text', reason: 'too_long' });
    return true;
  });
  assert.equal((await core.knex('mg_messages')).length, 0);
  const preview = await core.sender.preview(long);
  assert.deepEqual(preview.errors, [{ code: 'INVALID_REQUEST', field: 'text' }]);

  await addAccount(core, 'seven');
  const sent = await core.sender.send({ to: PHONE, text: 'x'.repeat(1601) });
  assert.equal(sent.channel, 'sms');
  await drain(core);
  assert.equal(fake.count('twilio.send'), 0);
});

test('chain: an empty variable stops WhatsApp through Twilio, not the SMS after it', async () => {
  const core = await twilioOnly();
  const variables = [
    { name: 'name', example: 'Ana' },
    { name: 'order', example: 'A-1', required: false },
  ];
  await approved(core, { variables });
  const send = () => core.sender.send({ to: PHONE, template: 'order_shipped', variables: { name: 'Ana' } });
  await assert.rejects(send(), (error) => {
    assert.equal(error.code, 'MISSING_VARIABLE');
    assert.equal(error.details.field, 'order', 'the only channel names the variable');
    return true;
  });
  await addAccount(core, 'seven');
  await core.templates.create({
    key: 'order_shipped',
    channel: 'sms',
    language: 'de',
    name: 'SMS',
    content: { text: 'Hallo {{name}} {{order}}' },
    variables,
  });
  assert.equal((await send()).channel, 'sms');
  // A variable every channel needs is still an error at once.
  await assert.rejects(core.sender.send({ to: PHONE, template: 'order_shipped', variables: {} }), {
    code: 'MISSING_VARIABLE',
  });
});

test('hidden numbers: messages arrive under the user ID, with and without the prefix Twilio puts before it', async () => {
  const id = 'US.1A2B3C4D5E6F7G8H9I0J';
  for (const fields of [{ ExternalUserId: `whatsapp:${id}` }, { ExternalUserId: id }, {}]) {
    const core = await twilioOnly();
    const other = await twilioAccount(core, { ...OTHER_LOGIN, from: OTHER_NUMBER }, { priority: 1 });
    await hook(core, core.twilio, inbound({ From: `whatsapp:${id}`, Body: 'Hi', ...fields }));
    const row = await newest(core, 'mg_inbound');
    assert.equal(row.kind, 'text');
    const contact = await core.contacts.getRowById(row.contact_id);
    assert.equal(contact.phone_hash, null);

    // The ID belongs to the business that was written to, so a template goes through that number.
    const created = await template(core);
    await core.submitTemplate(created.id, core.twilio.id);
    await core.submitTemplate(created.id, other.id);
    decide('approved');
    core.tick(25 * HOUR);
    await core.twilioTemplates.poll();
    await core.sender.send({ contactId: contact.document_id, template: 'order_shipped', variables: vars });
    await drain(core);
    const [sent] = fake.of('twilio.send').map((r) => r.form);
    assert.deepEqual([sent.From, sent.To], [`whatsapp:${NUMBER}`, `whatsapp:${id}`]);
    fake.reset();
  }
  // Next to the phone number the user ID joins the known contact.
  const core = await twilioOnly();
  await hook(core, core.twilio, inbound({ ExternalUserId: `whatsapp:${id}`, Body: 'Hi' }));
  assert.ok((await core.contacts.getRowById(core.contact.id)).wa_user_hash);
});

test('two Twilio accounts: neither changes messages, answers or approvals of the other', async () => {
  const core = await twilioOnly();
  const other = await twilioAccount(core, { ...OTHER_LOGIN, from: OTHER_NUMBER });
  const created = await template(core);
  await core.submitTemplate(created.id, core.twilio.id);
  await core.submitTemplate(created.id, other.id);
  decide('approved');
  core.tick(5 * MINUTE);
  await core.twilioTemplates.poll();
  const send = { to: PHONE, template: 'order_shipped', variables: vars };
  await core.sender.send(send);
  await drain(core);
  const message = await newest(core, 'mg_messages');

  // A valid signature of the other account says nothing about this message.
  const failed = { MessageSid: message.provider_message_id, MessageStatus: 'failed', ErrorCode: '63042' };
  await hook(core, other, failed, OTHER_LOGIN);
  assert.equal((await newest(core, 'mg_messages')).status, 'sent');

  // Its status that arrives before the message is known waits for its own message only.
  const early = { MessageSid: `SM${'9'.repeat(32)}`, MessageStatus: 'failed', ErrorCode: '63024' };
  await hook(core, other, early, OTHER_LOGIN);
  fake.queue('twilio.send', { status: 201, json: { sid: early.MessageSid, status: 'queued' } });
  await core.sender.send(send);
  await drain(core);
  assert.equal((await newest(core, 'mg_messages')).status, 'sent');

  // A quote of a foreign message is no link to it.
  const quoted = inbound({
    From: `whatsapp:${PHONE2}`,
    To: `whatsapp:${OTHER_NUMBER}`,
    Body: 'x',
    OriginalRepliedMessageSid: message.provider_message_id,
  });
  await hook(core, other, quoted, OTHER_LOGIN);
  assert.equal((await newest(core, 'mg_inbound')).reply_to_message_id, null);

  // Meta stopping the template in one account leaves the other one alone.
  await hook(core, core.twilio, failed);
  const states = (await dto(core, created.id)).approvals.map((a) => [a.owner, a.status]);
  assert.deepEqual(states, [
    [OWNER, 'DISABLED'],
    [OTHER_LOGIN.accountSid, 'APPROVED'],
  ]);
});

test('SMS: a status with the signature of another Twilio account changes nothing', async () => {
  const core = await twilioOnly();
  const own = await addAccount(core, 'twilio');
  const other = await addAccount(core, 'twilio', { config: OTHER_LOGIN, fields: { priority: 900 } });
  await core.sender.send({ to: PHONE, channel: 'sms', text: 'Hi', accountId: own.id });
  await drain(core);
  const status = { MessageSid: (await newest(core, 'mg_messages')).provider_message_id, MessageStatus: 'delivered' };
  await hook(core, other, status, OTHER_LOGIN);
  assert.equal((await newest(core, 'mg_messages')).status, 'sent');
  await hook(core, own, status);
  assert.equal((await newest(core, 'mg_messages')).status, 'delivered');
});

test('inbound: a number that is not connected gets no answer through another one', async () => {
  const core = await twilioOnly();
  await addAccount(core, 'meta', { fields: { priority: 1 } });
  const foreign = inbound({ Body: 'Hallo?', To: `whatsapp:${OTHER_NUMBER}` });
  assert.equal((await hook(core, core.twilio, foreign)).status, 200);
  assert.equal((await core.knex('mg_inbound')).length, 0);
  assert.equal((await core.knex('mg_wa_windows')).length, 0);
  await assert.rejects(core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'Antwort' }), {
    code: 'WINDOW_CLOSED',
  });

  // A connected number that is switched off still receives.
  const off = await twilioAccount(core, { from: OTHER_NUMBER }, { isActive: false });
  await hook(core, core.twilio, inbound({ Body: 'Noch da?', To: `whatsapp:${OTHER_NUMBER}` }));
  assert.equal((await newest(core, 'mg_inbound')).account_id, (await core.accounts.getRow(off.id)).id);
});

test('answers: typed text only answers the newest question of the number it was sent to', async () => {
  const core = await twilioOnly();
  const second = await twilioAccount(core, { from: OTHER_NUMBER });
  await core.compositions.create(question('list'));
  await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
  await core.sender.send({ to: PHONE, template: 'appointment' });
  await drain(core);
  const asked = await newest(core, 'mg_messages');

  await hook(core, second, inbound({ Body: 'Ja', To: `whatsapp:${OTHER_NUMBER}` }));
  assert.equal((await newest(core, 'mg_inbound')).kind, 'text', 'written to the other number');

  core.tick(HOUR);
  await core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'Sollen wir anrufen?', accountId: core.twilio.id });
  await drain(core);
  core.tick(MINUTE);
  await hook(core, core.twilio, inbound({ Body: 'Ja' }));
  const free = await newest(core, 'mg_inbound');
  assert.deepEqual([free.kind, free.button_payload], ['text', null], 'a newer message was in between');
  assert.equal(free.reply_to_message_id, (await newest(core, 'mg_messages')).id);

  // Quoting the question still answers it.
  await hook(core, core.twilio, inbound({ Body: 'Ja', OriginalRepliedMessageSid: asked.provider_message_id }));
  const answer = await newest(core, 'mg_inbound');
  assert.deepEqual([answer.kind, answer.button_payload], ['button', 'cancel_yes']);
});

test('review: a text changed behind our back is not approved', async () => {
  const core = await twilioOnly();
  const created = await approved(core);
  assert.equal(created.approvalStatus, 'APPROVED');
  // An older version of the plugin saves the text and knows nothing of the approvals.
  const row = await core.templates.getRow(created.id);
  const content = JSON.stringify({ body: 'Ganz neuer Text {{name}} {{order}}' });
  const old = { content, version: row.version + 1 };
  await core.knex('mg_templates').where('id', row.id).update(old);
  assert.equal((await dto(core, created.id)).approvalStatus, 'DRAFT');
  await assert.rejects(core.sender.send({ to: PHONE, template: 'order_shipped', variables: vars }), {
    code: 'TEMPLATE_NOT_APPROVED',
  });
});

test('review: a template that is gone at Twilio goes out through Meta, and Twilio waits for a new approval', async () => {
  const core = await twilioOnly();
  const created = await approved(core);
  await addAccount(core, 'meta', { fields: { priority: 900 } });
  await core.knex('mg_templates').update({ approval_status: 'APPROVED' });
  fake.twilioContents.clear();
  await core.sender.send({ to: PHONE, template: 'order_shipped', variables: vars });
  await drain(core);
  assert.equal(fake.count('meta.send'), 1);
  assert.equal((await newest(core, 'mg_messages')).status, 'sent');
  const [twilio] = (await dto(core, created.id)).approvals.filter((a) => a.provider === 'twilio');
  assert.notEqual(twilio.status, 'APPROVED');
  // The next message does not try Twilio first again.
  const before = fake.count('twilio.send');
  await core.sender.send({ to: PHONE, template: 'order_shipped', variables: vars });
  await drain(core);
  assert.deepEqual([fake.count('meta.send'), fake.count('twilio.send')], [2, before]);
});

test('review: the reason Meta gives replaces the bare error code', async () => {
  const core = await twilioOnly();
  const created = await approved(core);
  await core.sender.send({ to: PHONE, template: 'order_shipped', variables: vars });
  await drain(core);
  const { provider_message_id: MessageSid } = await newest(core, 'mg_messages');
  await hook(core, core.twilio, { MessageSid, MessageStatus: 'failed', ErrorCode: '63040' });
  decide('rejected', 'TAG_CONTENT_MISMATCH');
  core.tick(MINUTE);
  await core.syncTemplates(core.twilio.id);
  assert.equal((await dto(core, created.id)).rejectionReason, 'TAG_CONTENT_MISMATCH');
});

test('window: a database error before anything was sent is tried again', async () => {
  const core = await twilioOnly();
  await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
  const buttons = [{ payload: 'ok', title: 'Ja' }];
  await core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'Gut?', buttons });
  const real = core.ctx.knex;
  let failed = false;
  core.ctx.knex = new Proxy(real, {
    apply(target, self, args) {
      if (args[0] === 'mg_window_contents' && !failed) {
        failed = true;
        throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' });
      }
      return Reflect.apply(target, self, args);
    },
  });
  await core.outbox.tick();
  core.ctx.knex = real;
  assert.equal((await newest(core, 'mg_messages')).status, 'queued');
  core.tick(5 * MINUTE);
  await drain(core);
  assert.equal(fake.count('twilio.send'), 1);
});

test('webhook: a database error is reported to Twilio, so that it sends the status again', async () => {
  const core = await twilioOnly();
  await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
  await core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'Hi' });
  await drain(core);
  const status = { MessageSid: (await newest(core, 'mg_messages')).provider_message_id, MessageStatus: 'delivered' };
  const real = core.ctx.knex;
  core.ctx.knex = new Proxy(real, {
    apply(target, self, args) {
      const query = Reflect.apply(target, self, args);
      if (args[0] === 'mg_webhook_receipts')
        query.insert = () => Promise.reject(Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' }));
      return query;
    },
  });
  await assert.rejects(hook(core, core.twilio, status), { code: 'SQLITE_BUSY' });
  core.ctx.knex = real;
  await hook(core, core.twilio, status);
  assert.equal((await newest(core, 'mg_messages')).status, 'delivered');
});

test('accounts: "Test connection" replaces an own webhook address nobody answers any more', async () => {
  const core = await twilioOnly();
  const sender = { sid: `XE${'1'.repeat(32)}`, sender_id: `whatsapp:${NUMBER}`, status: 'ONLINE', webhook: {} };
  fake.twilioSenders.push(sender);
  await core.accounts.testConnection(core.twilio.id);
  const dead = sender.webhook.callback_url;
  await core.accounts.remove(core.twilio.id);
  const again = await twilioAccount(core);
  const result = await core.accounts.testConnection(again.id);
  assert.equal(result.info.sender.webhook, 'ours');
  assert.notEqual(sender.webhook.callback_url, dead);
  assert.ok(sender.webhook.callback_url.endsWith((await core.accounts.getRow(again.id)).webhook_path));
});

test('marketing: the stop ends when consent is taken back and given anew, not when it is repeated', async () => {
  const core = await twilioOnly();
  const id = core.contact.id;
  const stopped = async () => Boolean((await core.contacts.getRowById(id)).wa_marketing_stop_at);
  await core.contacts.setConsent(id, 'whatsapp', 'granted', 'shop');
  await core.contacts.setWhatsappMarketing(id, true);
  await core.contacts.setConsent(id, 'whatsapp', 'granted', 'shop');
  assert.equal(await stopped(), true);
  await core.contacts.setConsent(id, 'whatsapp', 'revoked', 'shop');
  await core.contacts.setConsent(id, 'whatsapp', 'granted', 'shop');
  assert.equal(await stopped(), false);
});

test('credentials in this file are synthetic', () => {
  assert.match(LOGIN.accountSid, /^AC(a){32}$/);
  assert.equal(CREDS.twilio.accountSid, LOGIN.accountSid);
});
