'use strict';

/**
 * Admin helpers for the message log and the template editor: CSV export,
 * list filters, starter templates, copies and versions, variable renaming,
 * languages and code samples.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { makeCore } = require('./helpers/core');

const load = (name) => import(path.join(__dirname, '..', 'admin', 'src', 'utils', name));
const CHANNELS = ['whatsapp', 'rcs', 'telegram', 'sms'];

test('csv: quoting, separators and formula cells', async () => {
  const { csvCell, csvSeparator, toCsv } = await load('csv.mjs');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('a,b', ';'), 'a,b');
  assert.equal(csvCell('say "hi"\nnow'), '"say ""hi""\nnow"');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(0), '0');
  // Phone numbers stay readable, everything a spreadsheet would run is text.
  for (const phone of ['+4915123456789', '+491•••89', '-3']) assert.equal(csvCell(phone), phone);
  for (const formula of ['=1+1', '@SUM(A1)', '+1+cmd', '-1+1', '\t=1']) assert.equal(csvCell(formula)[0], "'");
  assert.equal(csvSeparator('de'), ';');
  assert.equal(csvSeparator('en'), ',');
  assert.equal(toCsv(['A', 'B'], [[1, 'x']], ';'), '\uFEFFA;B\r\n1;x\r\n');
});

test('csv: columns of a message, with and without the full number', async () => {
  const { MESSAGE_COLUMNS } = await load('csv.mjs');
  const row = (m) => Object.fromEntries(MESSAGE_COLUMNS.map(([id, value]) => [id, value(m)]));
  const message = {
    id: 'm1',
    createdAt: 0,
    sentAt: Date.UTC(2027, 0, 2),
    recipient: { phone: '+4915123456789', phoneMasked: '+491•••89' },
    content: { text: 'Hello' },
    account: { name: 'Shop' },
    replies: { count: 2, lastAt: Date.UTC(2027, 0, 3), lastText: 'Yes' },
  };
  const full = row(message);
  assert.equal(full.recipient, '+4915123456789');
  assert.equal(full.sent, '2027-01-02T00:00:00.000Z');
  assert.equal(full.replies, 2);
  assert.equal(full.lastReply, 'Yes');
  assert.equal(row({ ...message, recipient: { phoneMasked: '+491•••89' } }).recipient, '+491•••89');
  assert.equal(row({ id: 'm2' }).replies, 0);
});

test('message filters: URL query to API parameters', async () => {
  const { messageFilters, messageId } = await load('messages.mjs');
  assert.deepEqual(messageFilters({}), {});
  assert.deepEqual(messageFilters({ template: 'a', replies: 'yes', phone: '+49', page: '2', message: 'x' }, 5), {
    templateKey: 'a',
    replied: 'true',
    phone: '+49',
    from: 5,
  });
  assert.equal(messageFilters({ replies: 'no' }).replied, 'false');
  assert.equal(messageFilters({ replies: 'other' }).replied, undefined);
  assert.equal(messageId('msg000000001'), 'msg000000001');
  assert.equal(messageId('../settings'), null);
  assert.equal(messageId(undefined), null);
});

test('starters: every text is valid in every language and channel, in the editor and on the server', async () => {
  const { STARTER_KEYS, STARTER_LANGUAGES, starterDraft, starterLanguage } = await load('starters.mjs');
  const { templatePayload, validateTemplate } = await load('templates.mjs');
  const core = await makeCore();
  for (const key of STARTER_KEYS)
    for (const language of STARTER_LANGUAGES)
      for (const channel of CHANNELS) {
        const label = `${key} ${language} ${channel}`;
        const draft = starterDraft(key, { name: 'Starter', language, channel });
        assert.deepEqual(validateTemplate(draft, { forSubmit: channel === 'whatsapp' }), {}, label);
        // Meta refuses a body that starts or ends with a variable.
        const text = draft.content.body ?? draft.content.text;
        assert.doesNotMatch(text, /^\s*\{\{|\}\}\s*$/, label);
        const saved = await core.templates.create(templatePayload(draft, true));
        assert.equal(saved.key, key, label);
        assert.ok(
          saved.variables.every((v) => v.example),
          label
        );
      }
  assert.equal(starterLanguage('pt-BR'), 'pt');
  assert.equal(starterLanguage('ja'), 'en');
});

test('switchChannel: keeps the buttons the new channel can show', async () => {
  const { switchChannel } = await load('templates.mjs');
  const draft = {
    channel: 'whatsapp',
    content: {
      body: 'Hi',
      footer: 'Bye',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Yes', payload: 'yes' },
        { type: 'URL', text: 'Shop', url: 'https://shop.example' },
        { type: 'COPY_CODE', text: 'Copy', variable: 'code' },
      ],
    },
  };
  assert.deepEqual(switchChannel(draft, 'rcs').content, {
    text: 'Hi',
    buttons: [
      { type: 'QUICK_REPLY', title: 'Yes', payload: 'yes' },
      { type: 'URL', title: 'Shop', url: 'https://shop.example' },
    ],
  });
  assert.deepEqual(switchChannel(draft, 'telegram').content.buttons, [{ title: 'Yes', payload: 'yes' }]);
  assert.equal(switchChannel(draft, 'whatsapp'), draft);
  assert.deepEqual(switchChannel(switchChannel(draft, 'telegram'), 'whatsapp').content.buttons, [
    { type: 'QUICK_REPLY', text: 'Yes', payload: 'yes' },
  ]);
});

test('copyTemplate: a copy gets its own key, a version keeps it; provider state stays behind', async () => {
  const { copyTemplate } = await load('templates.mjs');
  const template = {
    id: 't1',
    key: 'order',
    name: 'Order',
    channel: 'rcs',
    language: 'de',
    category: 'UTILITY',
    parameterFormat: 'named',
    approvalStatus: 'APPROVED',
    content: { text: 'Hi {{name}}', title: 'T', contentSid: 'HX1', variableOrder: ['name'] },
    variables: [{ name: 'name', example: 'Anna' }],
  };
  const copy = copyTemplate(template, { name: 'Copy of Order' });
  assert.deepEqual(
    [copy.key, copy.name, copy.id, copy.approvalStatus],
    ['order_copy', 'Copy of Order', undefined, undefined]
  );
  assert.deepEqual(copy.content, { text: 'Hi {{name}}', title: 'T' });
  const version = copyTemplate(template, { variant: true });
  assert.deepEqual([version.key, version.name], ['order', 'Order']);
  version.variables[0].example = 'changed';
  assert.equal(template.variables[0].example, 'Anna', 'the source is not touched');
  assert.equal(template.content.contentSid, 'HX1');
});

test('renameVariable: text, header, buttons and definition; refuses bad and taken names', async () => {
  const { renameVariable, syncVariables } = await load('templates.mjs');
  const draft = {
    channel: 'whatsapp',
    parameterFormat: 'named',
    content: {
      header: { format: 'TEXT', text: 'For {{ name }}' },
      body: '{{name}} {{name_2}}',
      buttons: [
        { type: 'URL', text: 'name', url: 'https://shop.example/{{name}}' },
        { type: 'COPY_CODE', text: 'Copy', variable: 'name' },
      ],
    },
    variables: [{ name: 'name', example: 'Anna', label: 'First name' }],
  };
  const { draft: next, error } = renameVariable(draft, 'name', 'first_name');
  assert.equal(error, null);
  assert.equal(next.content.header.text, 'For {{first_name}}');
  assert.equal(next.content.body, '{{first_name}} {{name_2}}');
  assert.equal(next.content.buttons[0].url, 'https://shop.example/{{first_name}}');
  assert.equal(next.content.buttons[0].text, 'name');
  assert.equal(next.content.buttons[1].variable, 'first_name');
  assert.equal(syncVariables(next).find((v) => v.name === 'first_name').example, 'Anna');
  assert.equal(renameVariable(draft, 'name', 'Name').error, 'invalid');
  assert.equal(renameVariable(draft, 'name', '').error, 'invalid');
  assert.equal(renameVariable(draft, 'name', 'name_2').error, 'duplicate');
  assert.equal(renameVariable(draft, 'name', 'name').draft, draft);
});

test('nextVariable: free name per style', async () => {
  const { nextVariable } = await load('templates.mjs');
  const draft = (body, parameterFormat) => ({ channel: 'whatsapp', parameterFormat, content: { body } });
  assert.equal(nextVariable(draft('{{variable_1}}', 'named')), 'variable_2');
  assert.equal(nextVariable(draft('{{1}} {{2}}', 'positional')), '3');
});

test('languages: names in the admin language, unknown codes stay', async () => {
  const { TEMPLATE_LANGUAGES, languageLabel, languageOptions } = await load('languages.mjs');
  const { LANGUAGE_PATTERN } = await load('templates.mjs');
  for (const code of TEMPLATE_LANGUAGES) assert.match(code, LANGUAGE_PATTERN);
  assert.equal(new Set(TEMPLATE_LANGUAGES).size, TEMPLATE_LANGUAGES.length);
  assert.equal(languageLabel('de', 'en'), 'German (de)');
  assert.equal(languageLabel('pt_BR', 'de'), 'Portugiesisch (Brasilien, pt_BR)');
  assert.ok(languageOptions('en', 'xx_YY').some((o) => o.code === 'xx_YY'));
});

test('snippets: valid JavaScript and a shell-safe request', async () => {
  const { curlSnippet, serviceSnippet } = await load('snippets.mjs');
  const template = {
    key: 'order',
    channel: 'whatsapp',
    language: 'en',
    parameterFormat: 'named',
    content: { body: "It's {{name}}" },
    variables: [{ name: 'name', example: "O'Neil \\ `$(x)`" }],
  };
  const call = serviceSnippet(template);
  let sent;
  const strapi = { plugin: () => ({ service: () => ({ send: async (input) => (sent = input) }) }) };
  await new Function('strapi', `return (async () => { ${call} })()`)(strapi);
  assert.deepEqual(sent, {
    to: '+4915123456789',
    channel: 'whatsapp',
    template: 'order',
    language: 'en',
    variables: { name: "O'Neil \\ `$(x)`" },
  });
  const shell = curlSnippet(template, 'https://cms.example.test/api/magic-messagegate/messages');
  const { execFileSync } = require('node:child_process');
  const body = execFileSync('sh', ['-c', `curl() { for a; do last=$a; done; printf %s "$last"; }; ${shell}`], {
    env: { PATH: process.env.PATH, STRAPI_API_TOKEN: 'x' },
  });
  assert.deepEqual(JSON.parse(body.toString()).data, sent);
});
