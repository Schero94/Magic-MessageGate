'use strict';

/** Typed answers: "1" in an SMS means the same as a tap on the first button. */
const test = require('node:test');
const assert = require('node:assert/strict');

const { chosen } = require('../server/src/core/answers');
const { startFakeProviders } = require('./helpers/fake-providers');
const { PHONE } = require('./helpers/core');
const { allChannels } = require('./helpers/channels');

let fake;
test.before(async () => {
  fake = await startFakeProviders();
});
test.after(() => fake.close());
test.beforeEach(() => fake.reset());

const one = {
  options: [
    { title: 'Ja', payload: 'yes' },
    { title: 'Nein, danke', payload: 'no' },
    { title: '10 Uhr', payload: 'ten' },
  ],
};
const several = { ...one, multiple: true };

test('numbers and titles are read, everything else stays a text', () => {
  for (const text of [
    '1',
    ' 1 ',
    '1.',
    '1)',
    '(1)',
    '#1',
    '1\uFE0F\u20E3',
    '１',
    'ja',
    'JA!',
    'Ja.',
    '1 Ja',
    '1: ja',
    '1) Ja',
    '1 - Ja',
  ])
    assert.deepEqual(chosen(text, one), [0], JSON.stringify(text));
  assert.deepEqual(chosen('nein, danke', one), [1]);
  assert.deepEqual(chosen('10 Uhr', one), [2], 'a title that starts with a number');
  for (const text of [
    '',
    '0',
    '4',
    '10',
    '99',
    '1 2',
    '1 2 3',
    '1 Stunde später',
    'ja aber später',
    '2 Ja',
    'x'.repeat(200),
    '1.5',
    '-1',
  ])
    assert.deepEqual(chosen(text, one), [], JSON.stringify(text));
});

test('several numbers count only when several answers are allowed', () => {
  assert.deepEqual(chosen('1 3', several), [0, 2]);
  assert.deepEqual(chosen('3,1', several), [2, 0]);
  assert.deepEqual(chosen('1, 2 und 3', several), [], 'words are not guessed');
  assert.deepEqual(chosen('1 1', several), [0]);
  assert.deepEqual(chosen('1 7', several), [], 'one wrong number: nothing is guessed');
});

/** One SMS from the contact; returns the stored row. */
async function sms(core, text) {
  assert.equal(
    (
      await core.hook.seven('sms_mo', {
        id: `m${Math.random()}`,
        sender: PHONE,
        text,
        time: String(core.ctx.now() / 1000),
      })
    ).status,
    200
  );
  return (await core.inboundRows()).at(-1);
}

test('SMS: the number belongs to the newest question, within the reply window', async () => {
  const core = await allChannels(fake);
  assert.equal((await sms(core, '1')).kind, 'text', 'no question was asked');
  await core.compose();
  const first = await core.sendIt({ channel: 'sms' });
  await core.compose(
    { text: 'Wie war es?', answers: { kind: 'buttons', options: [{ title: 'Gut', payload: 'good' }] } },
    { key: 'rating' }
  );
  await core.work();
  const row = await sms(core, '3');
  assert.deepEqual([row.kind, row.button_payload], ['button', 'move']);
  assert.equal(row.reply_match, 'recent', 'a typed number names no message');
  assert.equal(row.reply_to_message_id, (await core.outbox.getRow(first.id)).id);
  assert.equal((await core.inbound.get(row.document_id)).text, '3', 'the original text is kept');

  core.advance(60_000);
  await core.sendIt({ channel: 'sms', template: 'rating', variables: {} });
  await core.work();
  assert.equal((await sms(core, '1')).button_payload, 'good');
  const outside = await sms(core, '3');
  assert.deepEqual([outside.kind, outside.button_payload], ['text', null], 'the newest question has one answer');

  core.advance(73 * 3_600_000);
  assert.equal((await sms(core, '1')).kind, 'text', 'too old to be sure');
});

test('SMS: a stop word wins over an answer with the same name', async () => {
  const core = await allChannels(fake);
  await core.compose({
    text: 'Weiter?',
    answers: {
      kind: 'buttons',
      options: [
        { title: 'Weiter', payload: 'go' },
        { title: 'Stop', payload: 'halt' },
      ],
    },
  });
  await core.sendIt({ channel: 'sms', variables: {} });
  await core.work();
  assert.equal((await sms(core, 'STOP')).kind, 'text');
  assert.equal(await core.contacts.consentStatus(core.contact.id, 'sms'), 'revoked');
});

test('the answers offered are kept encrypted, per message, and go with the contact', async () => {
  const core = await allChannels(fake);
  const dto = await core.compose();
  await core.sendIt({ channel: 'sms' });
  await core.work();
  const [stored] = await core.rowsOf();
  assert.ok(!stored.answers_sealed.includes('yes'));
  // The template changes later: "1" still means what was asked.
  const message = { ...dto.message, answers: { kind: 'buttons', options: [{ title: 'Anders', payload: 'other' }] } };
  await core.compositions.update(dto.id, { message });
  assert.equal((await sms(core, '1')).button_payload, 'yes');
  await core.eraseContact(core.contact.document_id);
  assert.equal((await core.rowsOf())[0].answers_sealed, null);
});
