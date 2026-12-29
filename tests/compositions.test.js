'use strict';

/**
 * Cross-channel messages: written once, stored as one normal template per
 * channel, sent in the native form of the channel, answered with the same
 * payload everywhere.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { startFakeProviders } = require('./helpers/fake-providers');
const { PHONE } = require('./helpers/core');
const { memoryFiles, PNG } = require('./helpers/files');
const { allChannels, QUESTION, VARS } = require('./helpers/channels');

let fake;
test.before(async () => {
  fake = await startFakeProviders();
});
test.after(() => fake.close());
test.beforeEach(() => fake.reset());

const input = (extra = {}) => ({
  key: 'appointment',
  language: 'de',
  name: 'Termin',
  channels: ['sms', 'telegram', 'whatsapp', 'rcs'],
  message: QUESTION,
  ...extra,
});

test('saving creates one template per channel with the same key and the same variables', async () => {
  const core = await allChannels(fake);
  const dto = await core.compositions.create(input());
  assert.deepEqual(dto.channels, ['rcs', 'whatsapp', 'telegram', 'sms'], 'always in sending order');
  assert.deepEqual(
    Object.entries(dto.templates).map(([channel, t]) => [channel, t.approvalStatus, t.linked]),
    [
      ['rcs', 'DRAFT', true],
      ['whatsapp', 'DRAFT', true],
      ['telegram', 'APPROVED', true],
      ['sms', 'APPROVED', true],
    ]
  );
  const templates = await core.templates.list();
  assert.equal(templates.length, 4);
  for (const template of templates) {
    assert.equal(template.key, 'appointment');
    assert.equal(template.compositionId, dto.id);
    assert.deepEqual(template.variables.map((v) => v.name).sort(), ['date', 'name']);
  }
  const text = Object.fromEntries(templates.map((t) => [t.channel, t.content.body || t.content.text]));
  assert.match(text.whatsapp, /\*\{\{date\}\}\*/, 'WhatsApp keeps its markup');
  assert.match(text.telegram, /<b>\{\{date\}\}<\/b>/, 'Telegram gets HTML');
  assert.ok(!/[*<]/.test(text.sms), 'SMS is plain text');
});

test('one invalid channel stores nothing, and the error names field and channel', async () => {
  const core = await allChannels(fake);
  // Descriptions have no place on a button and go into the text.
  const [yes, ...others] = QUESTION.answers.options;
  const answers = { ...QUESTION.answers, options: [{ ...yes, description: 'Wir freuen uns' }, ...others] };
  const long = { ...QUESTION, text: 'x'.repeat(1020), answers };
  await assert.rejects(core.compositions.create(input({ message: long })), (e) => {
    assert.equal(e.code, 'CONFIG_INVALID');
    assert.deepEqual([e.details.field, e.details.channel, e.details.reason], ['message.text', 'whatsapp', 'tooLong']);
    return true;
  });
  await assert.rejects(core.compositions.create(input({ channels: [] })), { code: 'CONFIG_INVALID' });
  await assert.rejects(core.compositions.create(input({ category: 'AUTHENTICATION' })), { code: 'CONFIG_INVALID' });
  const twice = {
    ...QUESTION,
    answers: { kind: 'buttons', options: [QUESTION.answers.options[0], { title: 'ja', payload: 'x' }] },
  };
  await assert.rejects(core.compositions.create(input({ message: twice })), (e) => e.details.reason === 'duplicate');
  assert.equal((await core.templates.list()).length, 0);
  assert.equal((await core.compositions.list()).length, 0);
});

test('editing updates the templates; only a changed text needs a new approval', async () => {
  const core = await allChannels(fake);
  const dto = await core.compose();
  assert.equal(dto.templates.whatsapp.approvalStatus, 'APPROVED');
  assert.equal(dto.templates.rcs.approvalStatus, 'APPROVED');

  const renamed = await core.compositions.update(dto.id, { version: dto.version, name: 'Termin bestätigen' });
  assert.equal(renamed.templates.whatsapp.approvalStatus, 'APPROVED', 'a new name changes no content');
  assert.equal(renamed.templates.rcs.approvalStatus, 'APPROVED');
  assert.equal(renamed.version, 2);

  const own = { ...QUESTION, texts: { sms: 'Termin {{date}} ok?' } };
  const shorter = await core.compositions.update(dto.id, { version: 2, message: own });
  assert.equal(shorter.templates.whatsapp.approvalStatus, 'APPROVED', 'an own SMS text leaves WhatsApp alone');
  const sms = await core.templates.resolve('sms', 'appointment', 'de');
  assert.match(sms.content, /Termin \{\{date\}\} ok\?/);

  const changed = await core.compositions.update(dto.id, {
    version: 3,
    message: { ...own, text: 'Neu, {{name}}: {{date}}?' },
  });
  assert.equal(changed.templates.whatsapp.approvalStatus, 'DRAFT');
  assert.equal(changed.templates.rcs.approvalStatus, 'DRAFT');
  await assert.rejects(core.compositions.update(dto.id, { version: 3, name: 'x' }), { code: 'STATE_CHANGED' });
});

test('what no provider stores costs no approval: the instruction for numbered answers', async () => {
  const core = await allChannels(fake);
  const dto = await core.compose();
  const card = await core.templates.resolve('rcs', 'appointment', 'de');
  const message = { ...QUESTION, answers: { ...QUESTION.answers, prompt: 'Antworte mit der Zahl.' } };
  const next = await core.compositions.update(dto.id, { message });
  assert.equal(next.templates.whatsapp.approvalStatus, 'APPROVED');
  assert.equal(next.templates.rcs.approvalStatus, 'APPROVED');
  const after = await core.templates.resolve('rcs', 'appointment', 'de');
  assert.equal(JSON.parse(after.content).contentSid, JSON.parse(card.content).contentSid, 'the card at Twilio stays');
  const { request } = await sentOn(core, 'sms');
  assert.match(request.form.text, /Antworte mit der Zahl/);

  // Another answer changes the buttons, so both need a new review.
  const options = [...QUESTION.answers.options.slice(0, 2), { title: 'Später', payload: 'later' }];
  const changed = await core.compositions.update(dto.id, {
    message: { ...QUESTION, answers: { kind: 'buttons', options } },
  });
  assert.equal(changed.templates.whatsapp.approvalStatus, 'DRAFT');
  assert.equal(changed.templates.rcs.approvalStatus, 'DRAFT');
});

test('a one-time code template of Meta cannot be replaced, and nothing is stored half', async () => {
  const core = await allChannels(fake);
  const code = await core.templates.create({
    key: 'appointment',
    channel: 'whatsapp',
    language: 'de',
    name: 'Code',
    content: { body: 'Code' },
  });
  await core.knex('mg_templates').where('document_id', code.id).update({ category: 'AUTHENTICATION' });
  const refused = { code: 'AUTH_TEMPLATE_FROM_META', details: { field: 'channels', channel: 'whatsapp' } };
  await assert.rejects(core.compositions.create(input({ replace: ['whatsapp'] })), refused);
  assert.deepEqual(await core.compositions.list(), []);
  assert.equal((await core.templates.list()).length, 1);

  const dto = await core.compositions.create(input());
  await assert.rejects(core.compositions.update(dto.id, { name: 'Neu', replace: ['whatsapp'] }), refused);
  assert.equal((await core.compositions.get(dto.id)).name, 'Termin');
});

test('a deselected channel is switched off, not deleted, and comes back with its approval', async () => {
  const core = await allChannels(fake);
  const dto = await core.compose();
  const without = await core.compositions.update(dto.id, { channels: ['whatsapp', 'sms'] });
  assert.equal(without.templates.rcs.isActive, false);
  assert.equal(await core.templates.resolve('rcs', 'appointment', 'de'), null);
  const again = await core.compositions.update(dto.id, { channels: ['rcs', 'whatsapp', 'sms'] });
  assert.equal(again.templates.rcs.isActive, true);
  assert.equal(again.templates.rcs.approvalStatus, 'APPROVED');
});

test('existing templates are never overwritten by accident', async () => {
  const core = await allChannels(fake);
  const old = await core.templates.create({
    key: 'appointment',
    channel: 'sms',
    language: 'de',
    name: 'Alt',
    content: { text: 'Mein eigener Text' },
  });
  const dto = await core.compositions.create(input());
  assert.equal(dto.templates.sms.linked, false);
  assert.equal((await core.templates.getRow(old.id)).name, 'Alt');

  const taken = await core.compositions.update(dto.id, { replace: ['sms'] });
  assert.equal(taken.templates.sms.linked, true);
  assert.match((await core.templates.getRow(old.id)).content, /1 Ja|Ja/);

  // Edited on its own afterwards: independent again.
  await core.templates.update(old.id, { content: { text: 'Wieder eigener Text' } });
  const later = await core.compositions.update(dto.id, { name: 'Neu' });
  assert.equal(later.templates.sms.linked, false);
  assert.match((await core.templates.getRow(old.id)).content, /Wieder eigener Text/);

  await core.compositions.remove(dto.id);
  assert.deepEqual(
    (await core.templates.list()).map((t) => t.id),
    [old.id],
    'deleting the message keeps the independent template'
  );
});

/** Sends the message on one channel and returns the provider request. */
async function sentOn(core, channel, extra = {}) {
  const res = await core.sendIt({ channel, ...extra });
  await core.work();
  const row = await core.outbox.getRow(res.id);
  assert.equal(row.status, 'sent', `${channel}: ${row.error_code}`);
  const route = { whatsapp: 'meta.send', rcs: 'twilio.send', telegram: 'telegram.send', sms: 'seven.send' }[channel];
  return { row, request: fake.of(route).at(-1) };
}

test('every channel gets its native form, and every answer comes back with the same payload', async () => {
  const core = await allChannels(fake);
  await core.compose();

  const wa = await sentOn(core, 'whatsapp');
  const quick = wa.request.json.template.components.filter((c) => c.sub_type === 'quick_reply');
  assert.deepEqual(
    quick.map((c) => c.parameters[0].payload),
    ['yes', 'no', 'move']
  );
  const rcs = await sentOn(core, 'rcs');
  assert.match(rcs.request.form.ContentSid, /^HX/);
  const card = fake.of('twilio.content').at(-1).json.types['twilio/card'];
  assert.deepEqual(
    card.actions.map((a) => [a.type, a.id]),
    [
      ['QUICK_REPLY', 'yes'],
      ['QUICK_REPLY', 'no'],
      ['QUICK_REPLY', 'move'],
    ]
  );
  const tg = await sentOn(core, 'telegram');
  assert.deepEqual(tg.request.json.reply_markup.inline_keyboard, [
    [{ text: 'Ja', callback_data: 'yes' }],
    [{ text: 'Nein', callback_data: 'no' }],
    [{ text: 'Verschieben', callback_data: 'move' }],
  ]);
  const sms = await sentOn(core, 'sms');
  assert.match(
    sms.request.form.text,
    /passt Montag\?[\s\S]*1 Ja\n2 Nein\n3 Verschieben\nEinfach mit der Zahl antworten\.$/
  );

  const answer = { title: 'Nein', payload: 'no', number: 2 };
  for (const { row } of [wa, rcs, tg, sms]) {
    assert.equal((await core.hook.answer(row, PHONE, '424242', answer)).status, 200);
    const inbound = (await core.inboundRows()).at(-1);
    assert.equal(inbound.kind, 'button', row.channel);
    assert.equal(inbound.button_payload, 'no', row.channel);
    assert.equal(inbound.reply_to_message_id, row.id, row.channel);
    const dto = await core.inbound.get(inbound.document_id);
    assert.equal(dto.buttonTitle, 'Nein', row.channel);
    const event = core.events.filter((e) => e.name === 'messagegate.message.received').at(-1).payload;
    assert.equal(event.buttonPayload, 'no');
    assert.equal(event.replyTo, row.document_id);
  }
  assert.equal(fake.count('telegram.answerCallback'), 1, 'the tap was acknowledged to Telegram');
});

test('a list opens natively inside the 24-hour window and falls back to buttons outside of it', async () => {
  const core = await allChannels(fake);
  const list = {
    ...QUESTION,
    answers: {
      kind: 'list',
      options: [
        { title: 'Montag', payload: 'mon', description: '9 bis 12 Uhr' },
        { title: 'Dienstag', payload: 'tue' },
        { title: 'Mittwoch', payload: 'wed' },
        { title: 'Donnerstag', payload: 'thu' },
      ],
    },
  };
  await core.compose(list);
  const outside = await sentOn(core, 'whatsapp');
  assert.equal(outside.request.json.type, 'template');

  await core.contacts.touch(core.contact.id, 'inbound', core.ctx.now(), 'whatsapp', core.rows.whatsapp.id);
  const inside = await sentOn(core, 'whatsapp');
  assert.equal(inside.request.json.type, 'interactive');
  const { interactive } = inside.request.json;
  assert.equal(interactive.type, 'list');
  assert.equal(interactive.action.button, 'Auswählen');
  assert.deepEqual(interactive.action.sections[0].rows[0], { id: 'mon', title: 'Montag', description: '9 bis 12 Uhr' });
  assert.equal(inside.row.cost_category, null, 'no template is billed');
});

test('inside the window a message goes out before Meta approved its template', async () => {
  const core = await allChannels(fake);
  await core.compositions.create(input());
  await assert.rejects(core.sendIt({ channel: 'whatsapp' }), { code: 'TEMPLATE_NOT_APPROVED' });
  await core.contacts.touch(core.contact.id, 'inbound', core.ctx.now(), 'whatsapp', core.rows.whatsapp.id);
  const { request } = await sentOn(core, 'whatsapp');
  assert.equal(request.json.interactive.type, 'button');
  assert.equal(request.json.interactive.header.text, 'Dein Termin');
  assert.equal(request.json.interactive.footer.text, 'Autohaus Muster');
  assert.deepEqual(
    request.json.interactive.action.buttons.map((b) => b.reply),
    [
      { id: 'yes', title: 'Ja' },
      { id: 'no', title: 'Nein' },
      { id: 'move', title: 'Verschieben' },
    ]
  );
});

const POLL = {
  text: 'Hallo {{name}}',
  answers: {
    kind: 'poll',
    question: 'Welche Tage passen im {{date}}?',
    multiple: true,
    options: [
      { title: 'Montag', payload: 'mon' },
      { title: 'Dienstag', payload: 'tue' },
      { title: 'Mittwoch', payload: 'wed' },
    ],
  },
};

test('Telegram: a real, non-anonymous poll; the vote is one answer of the right contact', async () => {
  const core = await allChannels(fake);
  await core.compose(POLL);
  const res = await core.sendIt({ channel: 'telegram', variables: { name: 'Ana', date: 'Mai' } });
  await core.work();
  const poll = fake.of('telegram.sendPoll')[0].json;
  assert.equal(poll.question, 'Welche Tage passen im Mai?');
  assert.equal(poll.is_anonymous, false);
  assert.equal(poll.allows_multiple_answers, true);
  assert.deepEqual(poll.options, [{ text: 'Montag' }, { text: 'Dienstag' }, { text: 'Mittwoch' }]);
  const row = await core.outbox.getRow(res.id);
  assert.ok(row.provider_ref, 'the poll id is stored to find the message again');

  const vote = (user, options) =>
    core.hook.telegram({ poll_answer: { poll_id: row.provider_ref, user: { id: user }, option_ids: options } });
  await vote(777, [0]);
  assert.equal((await core.inboundRows()).length, 0, 'a vote of somebody else is not this contact’s answer');
  await vote(424242, [0, 2]);
  await vote(424242, [0, 2]);
  const rows = await core.inboundRows();
  assert.equal(rows.length, 1, 'a repeated webhook is stored once');
  assert.equal(rows[0].button_payload, 'mon,wed');
  assert.equal(rows[0].reply_to_message_id, row.id);
  assert.equal(rows[0].reply_match, 'quoted');
  await vote(424242, []);
  assert.equal((await core.inboundRows()).length, 1, 'a withdrawn vote is no answer');
});

test('Telegram: a bot that does not report votes yet sends the poll as buttons', async () => {
  const core = await allChannels(fake);
  await core.compose(POLL);
  await core.knex('mg_accounts').where('channel', 'telegram').update({ webhook_state: null });
  assert.equal((await core.accounts.list()).find((a) => a.channel === 'telegram').receivesPolls, false);
  const { request } = await sentOn(core, 'telegram');
  assert.equal(fake.count('telegram.sendPoll'), 0);
  assert.match(request.json.text, /Welche Tage passen/);
  assert.equal(request.json.reply_markup.inline_keyboard.length, 3);
});

test('links, phone numbers and codes: a button where the channel has one, a line of text elsewhere', async () => {
  const core = await allChannels(fake);
  await core.compose({
    text: 'Hallo {{name}}, {{date}} geht es los.',
    actions: [
      { type: 'link', title: 'Details', url: 'https://shop.example.com/t/{{name}}' },
      { type: 'phone', title: 'Anrufen', phone: '+4930123456' },
      { type: 'copy', title: 'Code kopieren', value: 'SOMMER25' },
    ],
  });
  const tg = await sentOn(core, 'telegram');
  assert.deepEqual(tg.request.json.reply_markup.inline_keyboard, [
    [{ text: 'Details', url: 'https://shop.example.com/t/Ana' }],
    [{ text: 'Code kopieren', copy_text: { text: 'SOMMER25' } }],
  ]);
  assert.match(tg.request.json.text, /Anrufen: \+4930123456/);
  const sms = await sentOn(core, 'sms');
  assert.match(sms.request.form.text, /Details: https:\/\/shop\.example\.com\/t\/Ana/);
  assert.match(sms.request.form.text, /Anrufen: \+4930123456/);
  assert.match(sms.request.form.text, /Code kopieren: SOMMER25/);
  await sentOn(core, 'rcs');
  const content = fake.of('twilio.content').at(-1).json;
  assert.match(content.types['twilio/card'].actions[0].url, /\/t\/\{\{\d\}\}$/, 'numbered variable in the link');
});

test('a picture travels with the message: header, card, photo, poll or a link in the SMS', async () => {
  const files = memoryFiles();
  const core = await allChannels(fake, { files });
  const fileId = files.add({ name: 'map.png', mime: 'image/png', size: 2, url: '/uploads/map.png' }, PNG);
  const media = { fileId, format: 'IMAGE' };
  await core.compose({ ...QUESTION, media });
  const wa = await sentOn(core, 'whatsapp');
  assert.equal(
    wa.request.json.template.components.find((c) => c.type === 'header').parameters[0].image.link,
    'https://cms.example.test/uploads/map.png'
  );
  const tg = await core.sendIt({ channel: 'telegram' });
  await core.work();
  assert.equal((await core.outbox.getRow(tg.id)).status, 'sent');
  const photo = fake.of('telegram.sendPhoto')[0].json;
  assert.equal(photo.photo, 'https://cms.example.test/uploads/map.png');
  assert.equal(photo.reply_markup.inline_keyboard.length, 3);
  const sms = await sentOn(core, 'sms');
  assert.match(sms.request.form.text, /\/files\/[\s\S]*\n\n1 Ja\n2 Nein/, 'the answers stay at the end');

  await core.compositions.create(input({ key: 'vote', message: { ...POLL, media } }));
  const poll = await core.sendIt({ channel: 'telegram', template: 'vote' });
  core.advance(1_000);
  await core.work();
  assert.equal((await core.outbox.getRow(poll.id)).status, 'sent');
  assert.deepEqual(fake.of('telegram.sendPoll')[0].json.media, {
    type: 'photo',
    media: 'https://cms.example.test/uploads/map.png',
  });

  files.rows.delete(fileId);
  await assert.rejects(core.sendIt({ channel: 'sms' }), { code: 'ATTACHMENT_NOT_FOUND' });
});

test('the log shows what was asked, on every channel', async () => {
  const core = await allChannels(fake);
  await core.compose(POLL);
  const { id } = await core.sendIt({ channel: 'telegram', variables: { name: 'Ana', date: 'Mai' } });
  const { content } = await core.messageLog.get(id);
  assert.equal(content.text, 'Hallo Ana\n\nWelche Tage passen im Mai?');
  assert.deepEqual(content.buttons, ['Montag', 'Dienstag', 'Mittwoch']);
  const sms = await core.sendIt({ channel: 'sms', variables: VARS });
  assert.match((await core.messageLog.get(sms.id)).content.text, /1 Montag/);
});
