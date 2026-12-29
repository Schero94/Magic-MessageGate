'use strict';

/**
 * The compiler behind cross-channel messages: one message in, the native
 * content of every channel out, with a note for everything a channel shows
 * differently.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const compose = require('../server/src/shared/compose.mjs');

const { compile, validateMessage, whatsappSessionForm, plainText, telegramHtml, payloadFrom } = compose;

const FULL = {
  title: 'Appointment',
  text: 'Hello {{first_name}}, *tomorrow* at {{time}}. Does it still suit you?',
  footer: 'Example Shop',
  answers: {
    kind: 'buttons',
    options: [
      { title: 'Yes', payload: 'yes' },
      { title: 'No', payload: 'no' },
    ],
  },
  actions: [
    { type: 'link', title: 'Route', url: 'https://shop.example/route/{{id}}' },
    { type: 'phone', title: 'Call', phone: '+4930123456' },
    { type: 'copy', title: 'Voucher', value: 'SAVE10' },
  ],
};
const codes = (result) => result.notes.map((n) => n.code);

test('WhatsApp gets template buttons, quick replies first, and a text header', () => {
  const { content, tooLong, notes } = compile(FULL, 'whatsapp', { language: 'en' });
  assert.equal(content.header.format, 'TEXT');
  assert.equal(content.body, FULL.text, 'WhatsApp markup is the native one');
  assert.deepEqual(
    content.buttons.map((b) => b.type),
    ['QUICK_REPLY', 'QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'COPY_CODE']
  );
  assert.equal(content.buttons[4].value, 'SAVE10');
  assert.equal(tooLong, null);
  assert.deepEqual(
    notes.map((n) => n.code),
    ['copyLabelFixed', 'seeAllOptions', 'notOnDesktop']
  );
});

test('WhatsApp writes what its button limits do not allow into the text', () => {
  const link = (n) => ({ type: 'link', title: `L${n}`, url: `https://shop.example/${n}` });
  const { content, notes } = compile({ text: 'Hi', actions: [link(1), link(2), link(3)] }, 'whatsapp');
  assert.deepEqual(
    content.buttons.map((b) => b.url),
    ['https://shop.example/1', 'https://shop.example/2']
  );
  assert.match(content.body, /L3: https:\/\/shop\.example\/3$/);
  assert.deepEqual(notes, [{ code: 'actionsInText', count: 1 }]);
  const whole = compile(
    { text: 'Hi', actions: [{ type: 'link', title: 'Track', url: '{{tracking_url}}' }] },
    'whatsapp'
  );
  assert.equal(whole.content.buttons, undefined, 'Meta needs a fixed address in front of the variable');
  assert.match(whole.content.body, /Track: \{\{tracking_url\}\}/);
});

test('RCS gets up to 11 suggestions, a copy value goes into the text', () => {
  const { content, notes } = compile(FULL, 'rcs');
  assert.equal(content.title, 'Appointment');
  assert.deepEqual(
    content.buttons.map((b) => b.type),
    ['QUICK_REPLY', 'QUICK_REPLY', 'URL', 'PHONE_NUMBER']
  );
  assert.match(content.text, /tomorrow at/, 'markup is removed');
  assert.match(content.text, /Voucher: SAVE10/);
  assert.deepEqual(
    notes.map((n) => n.code),
    ['actionsInText', 'formattingRemoved']
  );
});

test('Telegram gets HTML, link and copy buttons; a phone number goes into the text', () => {
  const { content } = compile({ ...FULL, text: 'a < b & *bold* {{first_name}}' }, 'telegram');
  assert.match(content.text, /^<b>Appointment<\/b>\n\na &lt; b &amp; <b>bold<\/b> \{\{first_name\}\}/);
  assert.match(content.text, /Call: \+4930123456/);
  assert.match(content.text, /<i>Example Shop<\/i>$/);
  assert.deepEqual(content.buttons, [
    { title: 'Yes', payload: 'yes' },
    { title: 'No', payload: 'no' },
    { type: 'URL', title: 'Route', url: 'https://shop.example/route/{{id}}' },
    { type: 'COPY', title: 'Voucher', value: 'SAVE10' },
  ]);
});

test('SMS gets the text without markup and numbered answers with an instruction', () => {
  const { content, notes } = compile(FULL, 'sms', { language: 'de' });
  assert.doesNotMatch(content.text, /\*/);
  assert.match(content.text, /Route: https:\/\/shop\.example\/route\/\{\{id\}\}\nCall: \+4930123456\nVoucher: SAVE10/);
  assert.equal(content.answers.prompt, 'Einfach mit der Zahl antworten.');
  assert.equal(compose.numberedAnswers(content.answers), '1 Yes\n2 No\nEinfach mit der Zahl antworten.');
  assert.ok(notes.some((n) => n.code === 'answersNumbered'));
  assert.ok(notes.some((n) => n.code === 'replyNeedsNumber'));
});

test('a poll is native on Telegram only; the other channels ask with buttons or numbers', () => {
  const poll = {
    text: 'We plan the summer party.',
    answers: {
      kind: 'poll',
      question: 'Which day suits, {{first_name}}?',
      multiple: true,
      options: [
        { title: 'Friday', payload: 'fri' },
        { title: 'Saturday', payload: 'sat' },
      ],
    },
  };
  const telegram = compile(poll, 'telegram');
  assert.deepEqual(telegram.content.poll, { question: 'Which day suits, {{first_name}}?', multiple: true });
  assert.equal(telegram.content.buttons, undefined);
  assert.equal(telegram.content.text, 'We plan the summer party.', 'the question stands in the poll');
  const whatsapp = compile(poll, 'whatsapp');
  assert.match(whatsapp.content.body, /party\.\n\nWhich day suits/);
  assert.equal(whatsapp.content.buttons.length, 2);
  assert.deepEqual(codes(whatsapp), ['pollAsButtons', 'oneAnswerPerTap']);
  assert.deepEqual(codes(compile(poll, 'rcs')), ['pollAsButtons', 'oneAnswerPerTap']);
  assert.match(compile(poll, 'sms').content.answers.prompt, /1 2/);
});

test('list descriptions are explained in the text, because buttons have no room for them', () => {
  const list = {
    text: 'Choose a branch',
    answers: {
      kind: 'list',
      label: 'Branches',
      options: [
        { title: 'Berlin', payload: 'b', description: 'Main Street 1' },
        { title: 'Hamburg', payload: 'h' },
      ],
    },
  };
  for (const channel of ['whatsapp', 'rcs', 'telegram']) {
    const { content } = compile(list, channel);
    assert.match(content.body || content.text, /• Berlin: Main Street 1/, channel);
  }
  assert.match(compose.numberedAnswers(compile(list, 'sms').content.answers), /^1 Berlin \(Main Street 1\)\n2 Hamburg/);
  assert.equal(whatsappSessionForm(compile(list, 'whatsapp').content), 'list');
});

test('inside the 24-hour window WhatsApp has a form for lists, three replies, one link and plain text', () => {
  const answers = (n) => ({
    kind: 'buttons',
    options: Array.from({ length: n }, (_, i) => ({ title: `T${i}`, payload: `p${i}` })),
  });
  const form = (message) => whatsappSessionForm(compile(message, 'whatsapp').content);
  assert.equal(form({ text: 'x' }), 'text');
  assert.equal(form({ text: 'x', answers: answers(3) }), 'buttons');
  assert.equal(form({ text: 'x', answers: answers(4) }), null);
  assert.equal(form({ text: 'x', actions: [{ type: 'link', title: 'a', url: 'https://a.example' }] }), 'cta');
  assert.equal(form(FULL), null, 'replies mixed with links only fit a template');
});

test('a text that gets too long on one channel is reported with its length', () => {
  const long = { text: 'x'.repeat(1000), actions: [{ type: 'link', title: 'Open', url: '{{url}}' }] };
  assert.equal(compile(long, 'whatsapp').tooLong, null);
  long.text = 'x'.repeat(1020);
  assert.deepEqual(compile(long, 'whatsapp').tooLong, { max: 1024, length: 1035 });
  assert.equal(compile(long, 'sms').tooLong, null);
  const poll = { text: 'x'.repeat(1025), answers: { kind: 'poll', question: 'q', options: [] } };
  poll.answers.options = [1, 2].map((n) => ({ title: `${n}`, payload: `${n}` }));
  assert.equal(compile(poll, 'telegram').tooLong.max, 1024, 'a poll description is shorter than a message');
});

test('markup only counts at word edges and never inside a placeholder', () => {
  assert.equal(plainText('*a* _b_ ~c~ `d`'), 'a b c d');
  assert.equal(
    plainText('2 * 3 * 4 snake_case_name {{first_name}} _{{last_name}}_'),
    '2 * 3 * 4 snake_case_name {{first_name}} {{last_name}}'
  );
  assert.equal(telegramHtml('*{{first_name}}*'), '<b>{{first_name}}</b>');
  assert.equal(telegramHtml('<script>*x*'), '&lt;script&gt;*x*');
  assert.equal(telegramHtml('*fett _und_ schief*'), '<b>fett <i>und</i> schief</b>');
});

test('payloads come from the title and stay unique', () => {
  assert.equal(payloadFrom('Größe Äpfel!'), 'grosse_apfel');
  assert.equal(payloadFrom('Ja', ['ja']), 'ja_2');
  assert.equal(payloadFrom('👍'), 'answer');
});

test('validation names the field: titles, payloads, links, numbers and fixed texts', () => {
  assert.deepEqual(validateMessage(FULL), {});
  const bad = validateMessage({
    text: '',
    footer: '{{x}}',
    answers: {
      kind: 'buttons',
      options: [
        { title: 'Yes', payload: 'a b' },
        { title: 'yes', payload: 'b' },
        { title: 'An answer that is far too long', payload: 'b' },
      ],
    },
    actions: [
      { type: 'link', title: 'x', url: 'http://a.example' },
      { type: 'phone', title: 'x', phone: '030' },
      { type: 'copy', title: '', value: '' },
    ],
  });
  assert.deepEqual(bad, {
    text: 'required',
    footer: 'variable',
    'answers.options.0.payload': 'payload',
    'answers.options.1.title': 'duplicate',
    'answers.options.2.title': 'tooLong',
    'answers.options.2.payload': 'duplicate',
    'actions.0.url': 'url',
    'actions.1.phone': 'phone',
    'actions.2.title': 'required',
    'actions.2.value': 'required',
  });
  const poll = validateMessage({ answers: { kind: 'poll', options: [{ title: 'a', payload: 'a' }] } });
  assert.deepEqual(poll, { 'answers.question': 'required', 'answers.options': 'tooFew' });
});
