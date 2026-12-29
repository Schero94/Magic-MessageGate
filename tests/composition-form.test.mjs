/**
 * Form model of the builder for templates on all channels
 * (admin/src/utils/composition.mjs).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addOption,
  compositionPayload,
  compositionVariables,
  copyComposition,
  emptyComposition,
  fromTemplate,
  groupTemplates,
  previewFor,
  renameCompositionVariable,
  starterComposition,
  updateOption,
  validateComposition,
} from '../admin/src/utils/composition.mjs';
import { richParts, smsText } from '../admin/src/utils/templatePreview.mjs';
import { STARTER_KEYS, STARTER_LANGUAGES } from '../admin/src/utils/starters.mjs';

const filled = (message = {}, rest = {}) => ({
  ...emptyComposition('en'),
  name: 'Visit',
  key: 'visit',
  message: { text: 'Hello {{first_name}}', ...message },
  ...rest,
});

test('an empty template offers all channels in the order they are tried', () => {
  const draft = emptyComposition('de');
  assert.deepEqual(draft.channels, ['rcs', 'whatsapp', 'telegram', 'sms']);
  assert.equal(draft.language, 'de');
  assert.deepEqual(validateComposition(draft), { name: 'required', key: 'required', 'message.text': 'required' });
});

test('every starter is a valid template for all channels in every language', () => {
  for (const key of STARTER_KEYS)
    for (const language of STARTER_LANGUAGES) {
      const draft = starterComposition(key, { name: key, language });
      assert.deepEqual(validateComposition(draft), {}, `${key} ${language}`);
      assert.equal(draft.language, language);
      assert.ok(
        draft.variables.every((v) => v.example),
        `${key} ${language}: examples`
      );
    }
  const appointment = starterComposition('appointment_reminder', { name: 'Appointment', language: 'en' });
  assert.deepEqual(appointment.message.answers.options, [
    { title: 'Confirm', payload: 'confirm' },
    { title: 'Cancel', payload: 'cancel' },
  ]);
  assert.equal(appointment.message.answers.kind, 'buttons');
});

test('a new answer takes its code value from the title until the value is edited', () => {
  let answers = addOption({ kind: 'buttons', options: [] });
  answers = updateOption(answers, 0, { title: 'Größer als 5?' });
  assert.equal(answers.options[0].payload, 'grosser_als_5');
  answers = updateOption(answers, 0, { payload: 'bigger' });
  answers = updateOption(answers, 0, { title: 'Yes' });
  assert.equal(answers.options[0].payload, 'bigger');

  // Same title twice: the values stay different, the title is reported.
  answers = updateOption(addOption(answers), 1, { title: 'Bigger' });
  assert.equal(answers.options[1].payload, 'bigger_2');
});

test('the code value of a saved answer does not change with its title', () => {
  const answers = updateOption({ kind: 'buttons', options: [{ title: 'Yes', payload: 'yes' }] }, 0, { title: 'Sure' });
  assert.deepEqual(answers.options, [{ title: 'Sure', payload: 'yes' }]);
});

test('variables are collected from every part of the message, with their examples', () => {
  const draft = filled(
    {
      title: 'Order {{order_number}}',
      texts: { sms: 'Short {{code}}', rcs: '' },
      answers: { kind: 'poll', question: 'How was {{product}}?', options: [] },
      actions: [
        { type: 'link', title: 'Track', url: 'https://shop.example/{{order_number}}' },
        { type: 'copy', title: 'Copy', value: '{{coupon}}' },
      ],
    },
    { variables: [{ name: 'coupon', example: 'SAVE10', label: 'Coupon', required: false, maxLength: 15 }] }
  );
  const variables = compositionVariables(draft);
  assert.deepEqual(
    variables.map((v) => v.name),
    ['order_number', 'first_name', 'code', 'product', 'coupon']
  );
  assert.deepEqual(variables[4], {
    name: 'coupon',
    example: 'SAVE10',
    label: 'Coupon',
    required: false,
    maxLength: 15,
  });
});

test('renaming a variable changes every part of the message', () => {
  const draft = filled({
    texts: { sms: 'Hi {{first_name}}' },
    actions: [{ type: 'link', title: 'Open', url: 'https://shop.example/{{first_name}}' }],
  });
  const { draft: next, error } = renameCompositionVariable(draft, 'first_name', 'vorname');
  assert.equal(error, null);
  assert.equal(next.message.text, 'Hello {{vorname}}');
  assert.equal(next.message.texts.sms, 'Hi {{vorname}}');
  assert.equal(next.message.actions[0].url, 'https://shop.example/{{vorname}}');
  assert.equal(renameCompositionVariable(draft, 'first_name', 'First').error, 'invalid');
  const two = filled({ text: '{{a}} {{b}}' });
  assert.equal(renameCompositionVariable(two, 'a', 'b').error, 'duplicate');
});

test('the request holds only what is filled in, without the notes of the form', () => {
  const draft = filled({
    title: ' ',
    footer: '',
    texts: { sms: 'Short', rcs: ' ' },
    answers: updateOption(addOption({ kind: 'buttons', options: [], question: '', label: '' }), 0, { title: 'Yes' }),
    actions: [{ type: 'phone', title: 'Call', phone: '+49301234567', url: 'https://left.example', value: 'x' }],
  });
  const body = compositionPayload(draft, true);
  assert.deepEqual(body.message, {
    text: 'Hello {{first_name}}',
    texts: { sms: 'Short' },
    answers: { kind: 'buttons', options: [{ title: 'Yes', payload: 'yes' }] },
    actions: [{ type: 'phone', title: 'Call', phone: '+49301234567' }],
  });
  assert.equal(body.key, 'visit');
  assert.deepEqual(body.variables, [{ name: 'first_name', required: true, maxLength: 256 }]);

  const update = compositionPayload({ ...draft, version: 3 }, false);
  assert.equal(update.version, 3);
  assert.equal('key' in update, false);
  assert.equal('language' in update, false);
});

test('a text of its own for a channel that is not used is not sent', () => {
  const body = compositionPayload(filled({ texts: { sms: 'Short', rcs: 'Card' } }, { channels: ['rcs'] }), true);
  assert.deepEqual(body.message.texts, { rcs: 'Card' });
});

test('validation names the field, and the channel whose text gets too long', () => {
  assert.deepEqual(validateComposition(filled({}, { channels: [] })), { channels: 'required' });
  const long = 'x'.repeat(1024);
  const found = validateComposition(filled({ text: long, footer: 'Example Shop' }));
  assert.deepEqual(found, {}, 'WhatsApp keeps the footer apart from the text');
  const poll = validateComposition(
    filled({ text: long, answers: { kind: 'poll', question: 'Ok?', options: [{ title: 'Yes', payload: 'yes' }] } })
  );
  assert.equal(poll['message.answers.options'], 'tooFew');
  const asked = validateComposition(
    filled({
      text: long,
      answers: {
        kind: 'poll',
        question: 'Ok?',
        options: [
          { title: 'Yes', payload: 'yes' },
          { title: 'No', payload: 'no' },
        ],
      },
    })
  );
  // The question goes below the text on WhatsApp, which has room for 1024 characters.
  assert.deepEqual(asked, { 'channel.whatsapp': 'tooLong' });
});

test('the preview copes with a half-filled form', () => {
  const draft = filled({
    text: '',
    answers: { kind: 'buttons', options: [{ title: '', payload: '', auto: true }] },
    actions: [{ type: 'link' }, { type: 'phone' }, { type: 'copy' }],
  });
  for (const channel of draft.channels) {
    const { template, notes } = previewFor(draft, channel);
    assert.equal(template.channel, channel);
    assert.ok(Array.isArray(notes));
  }
});

test('an existing template becomes the start of one for all channels', () => {
  const whatsapp = fromTemplate({
    key: 'order_shipped',
    name: 'Order shipped',
    channel: 'whatsapp',
    language: 'en',
    category: 'UTILITY',
    parameterFormat: 'positional',
    content: {
      header: { format: 'TEXT', text: 'Order {{1}}' },
      body: 'Hello {{2}}',
      footer: 'Example Shop',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Thanks' },
        { type: 'URL', text: 'Track', url: 'https://shop.example/{{1}}' },
        { type: 'COPY_CODE', text: 'Copy', variable: 'coupon' },
      ],
    },
    variables: [
      { name: '1', example: 'A-1', required: true, maxLength: 40 },
      { name: '2', example: 'Anna', required: true, maxLength: 40 },
    ],
  });
  assert.equal(whatsapp.key, 'order_shipped');
  assert.deepEqual(whatsapp.message, {
    title: 'Order {{value_1}}',
    text: 'Hello {{value_2}}',
    footer: 'Example Shop',
    answers: { kind: 'buttons', options: [{ title: 'Thanks', payload: 'thanks' }] },
    actions: [
      { type: 'link', title: 'Track', url: 'https://shop.example/{{value_1}}' },
      { type: 'copy', title: 'Copy', value: '{{coupon}}' },
    ],
  });
  assert.equal(compositionVariables(whatsapp)[0].example, 'A-1');

  const telegram = fromTemplate({
    key: 'news',
    name: 'News',
    channel: 'telegram',
    language: 'de',
    category: 'MARKETING',
    content: {
      text: '<b>Neu</b> &amp; <i>gut</i>: <a href="https://shop.example">Shop</a>',
      buttons: [{ title: 'Ja', payload: 'ja' }],
    },
  });
  assert.equal(telegram.message.text, '*Neu* & _gut_: Shop');
  assert.deepEqual(telegram.message.answers.options, [{ title: 'Ja', payload: 'ja' }]);
});

test('a copy gets a key of its own and no state of the original', () => {
  const copy = copyComposition(
    { ...filled(), id: 'abc', version: 4, templates: { sms: { id: 'x' } }, createdAt: 1, updatedAt: 2 },
    { name: 'Copy of Visit' }
  );
  assert.equal(copy.key, 'visit_copy');
  assert.equal(copy.name, 'Copy of Visit');
  for (const field of ['id', 'version', 'templates', 'createdAt']) assert.equal(field in copy, false, field);
});

test('the list shows one row for a template on several channels', () => {
  const tpl = (id, channel, extra = {}) => ({
    id,
    key: 'visit',
    name: 'Visit',
    channel,
    language: 'en',
    category: 'UTILITY',
    approvalStatus: 'APPROVED',
    isActive: true,
    content: { text: channel },
    usage: { sent: 2, replied: 1 },
    ...extra,
  });
  const rows = groupTemplates([
    tpl('a', 'sms', { compositionId: 'm1' }),
    tpl('b', 'telegram', { language: 'de' }),
    tpl('c', 'whatsapp', { compositionId: 'm1', approvalStatus: 'DRAFT', content: { body: 'wa' } }),
    tpl('d', 'rcs', { compositionId: 'm1', isActive: false }),
  ]);
  assert.equal(rows.length, 2);
  const [row] = rows;
  assert.equal(row.compositionId, 'm1');
  assert.deepEqual(
    row.templates.map((t) => t.channel),
    ['rcs', 'whatsapp', 'sms']
  );
  assert.deepEqual(row.usage, { sent: 6, replied: 3 });
  assert.equal(rows[1].id, 'b');
  assert.equal(rows[1].templates.length, 1);
});

test('the preview splits a text into formatted passages, like the channel does', () => {
  assert.deepEqual(richParts('Hi *{{first_name}}*, _now_ 2 * 3', 'whatsapp'), [
    { text: 'Hi ' },
    { text: '{{first_name}}', bold: true },
    { text: ', ' },
    { text: 'now', italic: true },
    { text: ' 2 * 3' },
  ]);
  assert.deepEqual(richParts('<b>A <i>b</i></b> &lt;c&gt; 1 < 2', 'telegram'), [
    { text: 'A ', bold: true },
    { text: 'b', bold: true, italic: true },
    { text: ' <c> 1 < 2' },
  ]);
  assert.deepEqual(richParts('*plain*', 'sms'), [{ text: '*plain*' }]);
});

test('the SMS preview ends with the numbered answers', () => {
  const draft = filled({
    answers: {
      kind: 'buttons',
      options: [
        { title: 'Yes', payload: 'yes' },
        { title: 'No', payload: 'no' },
      ],
    },
  });
  const { template } = previewFor(draft, 'sms');
  assert.equal(smsText(template.content), 'Hello {{first_name}}\n\n1 Yes\n2 No\nReply with the number.');
});
