'use strict';

/**
 * Admin logic tests: pure utils, i18n completeness in five locales and a
 * source contract for the Design System rules (no hex colours, no CSS
 * variables, no window.confirm, every translation key defined).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { IntlMessageFormat } = require('intl-messageformat');

const ADMIN = path.join(__dirname, '..', 'admin', 'src');
const LOCALES = ['en', 'de', 'fr', 'es', 'pt'];
const load = (rel) => import(path.join(ADMIN, rel));
const read = (locale) => JSON.parse(fs.readFileSync(path.join(ADMIN, 'translations', `${locale}.json`), 'utf8'));

/** @returns {string[]} Admin source files. */
function sources() {
  const walk = (dir) =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  return walk(ADMIN).filter((f) => /\.(jsx?|mjs)$/.test(f));
}

/** @returns {Map<string, string>} Translation keys used in code with their default text. */
function usedKeys() {
  const keys = new Map();
  const patterns = [
    /\bt\(\s*'([^']+)'\s*,\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/gs,
    /getTranslation\('([^']+)'\)\s*,\s*defaultMessage:\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/gs,
    /id:\s*`\$\{PLUGIN_ID\}\.([^`]+)`\s*,\s*defaultMessage:\s*'((?:[^'\\]|\\.)*)'/gs,
  ];
  for (const file of sources()) {
    const src = fs.readFileSync(file, 'utf8');
    for (const re of patterns) for (const m of src.matchAll(re)) keys.set(m[1], (m[2] ?? m[3]).replace(/\\'/g, "'"));
  }
  return keys;
}

/** @param {string} message @returns {string[]} ICU argument names. */
const args = (message) => [...message.matchAll(/\{\s*([a-zA-Z_]+)\s*[,}]/g)].map((m) => m[1]).sort();

test('i18n: every key used in code exists in en.json with the same default text', () => {
  const en = read('en');
  const used = usedKeys();
  assert.ok(used.size > 400, `expected many keys, found ${used.size}`);
  for (const [key, text] of used) {
    assert.ok(key in en, `missing in en.json: ${key}`);
    assert.equal(en[key], text, `en.json differs from the code default for ${key}`);
  }
});

test('i18n: all five locales have the same keys, valid ICU and the same arguments', () => {
  const en = read('en');
  for (const locale of LOCALES) {
    const messages = read(locale);
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(en).sort(), `${locale}.json keys differ from en.json`);
    for (const [key, text] of Object.entries(messages)) {
      assert.ok(text.trim(), `${locale}:${key} is empty`);
      assert.doesNotThrow(() => new IntlMessageFormat(text, locale), `${locale}:${key} is not valid ICU`);
      assert.deepEqual(args(text), args(en[key]), `${locale}:${key} arguments differ`);
    }
  }
});

test('i18n: German text uses no forms of address', () => {
  const de = read('de');
  const address = /\b(Sie|Ihnen|Ihr|Ihre|Ihren|Ihrem|Ihrer|du|dich|dir|dein|deine|deinen|deinem|deiner)\b/;
  for (const [key, text] of Object.entries(de)) assert.doesNotMatch(text, address, `de:${key} addresses the reader`);
});

test('source contract: Design System tokens only, native dialogs, no CSS variables or window.confirm', () => {
  for (const file of sources()) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ADMIN, file);
    assert.doesNotMatch(src, /#[0-9a-fA-F]{3,8}\b(?![^\n]*@)/, `${rel} contains a hex colour`);
    assert.doesNotMatch(src, /var\(--/, `${rel} uses a CSS variable`);
    assert.doesNotMatch(src, /window\.(confirm|alert|prompt)\(/, `${rel} uses a browser dialog`);
    assert.doesNotMatch(src, /\bas=\{/, `${rel} uses "as" on a DS component (use "tag")`);
    assert.doesNotMatch(src, /rgba?\(/, `${rel} uses an rgb colour`);
    assert.doesNotMatch(src, /\bconsole\.(log|debug)\(/, `${rel} logs to the console`);
  }
});

test('source contract: narrow Grid items stack on phones (DS uses col below 520 px unless xs is set)', () => {
  for (const file of sources()) {
    if (file.includes('widgets')) continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const tag of src.match(/<Grid\.Item\b[^>]*>/g) || []) {
      const col = /col=\{(\d+)\}/.exec(tag);
      if (col && col[1] !== '12') assert.match(tag, /xs=/, `${path.relative(ADMIN, file)}: ${tag}`);
    }
  }
});

test('source contract: sections are RBAC gated and destructive actions use ConfirmAction', () => {
  const app = fs.readFileSync(path.join(ADMIN, 'pages', 'App.jsx'), 'utf8');
  for (const group of ['messages', 'templates', 'contacts', 'accounts', 'analytics', 'settings'])
    assert.match(app, new RegExp(`rbac\\.${group}\\.read`), `App does not gate ${group}`);
  for (const rel of [
    'pages/Accounts/index.jsx',
    'pages/Templates/TemplateList.jsx',
    'pages/Messages/MessageDetailModal.jsx',
    'pages/Contacts/ContactDetailModal.jsx',
  ])
    assert.match(fs.readFileSync(path.join(ADMIN, rel), 'utf8'), /<ConfirmAction/, `${rel} has no ConfirmAction`);
  for (const rel of ['pages/Settings/index.jsx', 'pages/Templates/TemplateEditor.jsx'])
    assert.match(
      fs.readFileSync(path.join(ADMIN, rel), 'utf8'),
      /<UnsavedBlocker/,
      `${rel} has no unsaved-changes blocker`
    );
});

test('permissions: the admin uses exactly the 16 server actions', () => {
  const src = fs.readFileSync(path.join(ADMIN, 'permissions.js'), 'utf8');
  const actions = [...src.matchAll(/action\('([a-z.]+)'\)/g)].map((m) => m[1]).sort();
  const { ACTIONS } = require('../server/src/permissions.js');
  assert.equal(actions.length, 16);
  assert.deepEqual(actions, ACTIONS.map((a) => a.uid).sort());
});

test('permissions: registered actions match the Strapi 5 action-provider schema', async () => {
  const { registerActions } = require('../server/src/permissions.js');
  let registered;
  const strapi = {
    service: () => ({ actionProvider: { registerMany: async (list) => (registered = list) } }),
  };
  await registerActions(strapi);
  assert.equal(registered.length, 16);
  const allowed = new Set(['uid', 'section', 'pluginName', 'displayName', 'subCategory']);
  for (const a of registered) {
    assert.equal(a.section, 'plugins');
    assert.match(a.uid, /^[a-z]([a-z|.|-]+)[a-z]$/);
    for (const key of Object.keys(a)) assert.ok(allowed.has(key), `unexpected key ${key} (category is settings-only)`);
  }
});

test('contacts: a WhatsApp user without a phone number is named as such', async () => {
  const c = await load('utils/contacts.mjs');
  assert.equal(c.contactKind({ phoneMasked: '+491•••01', waHandle: '@anna' }), 'phone');
  assert.equal(c.contactKind({ phoneMasked: null, waHandle: '@anna.beispiel' }), 'username');
  assert.equal(c.contactKind({ phoneMasked: null, waHandle: 'DE.•••1D' }), 'userId');
  assert.equal(c.contactKind({}), 'unknown');
  assert.equal(c.contactKind(null), 'unknown');
});

test('utils: list entries, template preview and SMS segments', async () => {
  const { validateListEntry } = await load('utils/lists.mjs');
  assert.equal(validateListEntry('country', 'DE', []), null);
  assert.equal(validateListEntry('country', 'de', []), 'invalid');
  assert.equal(validateListEntry('keyword', 'stop', ['STOP']), 'duplicate');
  assert.equal(validateListEntry('templateKey', '', []), 'required');

  const p = await load('utils/templatePreview.mjs');
  assert.deepEqual(p.placeholders('Hi {{name}}, {{ order }} {{name}}'), ['name', 'order']);
  assert.deepEqual(p.placeholders('Hi {{1}} {{2}}', 'positional'), ['1', '2']);
  assert.equal(p.renderText('Hi {{name}}', {}, { name: 'Ada' }), 'Hi Ada');
  assert.equal(p.renderText('Hi {{name}}', {}, {}), 'Hi {{name}}');
  assert.deepEqual(p.smsSegments('a'.repeat(160)), { encoding: 'GSM-7', characters: 160, segments: 1 });
  assert.equal(p.smsSegments('a'.repeat(161)).segments, 2);
  assert.equal(p.smsSegments('€'.repeat(80)).characters, 160);
  assert.equal(p.smsSegments('😀'.repeat(36)).encoding, 'UCS-2');
  assert.equal(p.smsSegments('😀'.repeat(36)).segments, 2);
  assert.equal(p.keyFromName('Bestellung versandt – Größe'), 'bestellung_versandt_grosse');
  assert.equal(p.keyFromName('123 Order'), 'order');
  assert.deepEqual(
    p.templateVariables({
      channel: 'whatsapp',
      content: {
        header: { format: 'TEXT', text: '{{a}}' },
        body: '{{b}}',
        buttons: [{ type: 'URL', url: 'https://x/{{c}}' }],
      },
    }),
    ['a', 'b', 'c']
  );
});

test('utils: template editor model mirrors the server limits', async () => {
  const m = await load('utils/templates.mjs');
  const draft = { ...m.emptyTemplate('whatsapp'), name: 'Order', key: 'order', content: { body: 'Hi {{name}}' } };
  assert.deepEqual(m.validateTemplate(draft), {});
  assert.deepEqual(m.validateTemplate(draft, { forSubmit: true }), { 'variables.name.example': 'example' });
  assert.equal(m.validateTemplate({ ...draft, key: 'Order' }).key, 'invalid');
  assert.equal(m.validateTemplate({ ...draft, content: { body: 'x'.repeat(1025) } })['content.body'], 'tooLong');
  assert.equal(
    m.validateTemplate({ ...draft, content: { body: 'x', buttons: [{ type: 'URL', text: 'Go', url: 'http://a' }] } })[
      'content.buttons.0.url'
    ],
    'https'
  );
  const vars = m.syncVariables({ ...draft, variables: [{ name: 'name', example: 'Ada' }, { name: 'gone' }] });
  assert.deepEqual(vars, [{ required: true, maxLength: 256, name: 'name', example: 'Ada' }]);
  const payload = m.templatePayload(
    { ...draft, content: { body: 'Hi {{name}}', header: { format: 'NONE' }, footer: ' ' } },
    false
  );
  assert.deepEqual(payload.content, { body: 'Hi {{name}}' });
  assert.equal(payload.key, undefined);
  assert.equal(m.templatePayload(draft, true).key, 'order');
  assert.deepEqual(m.switchChannel(draft, 'sms').content, { text: 'Hi {{name}}' });
  assert.equal(
    m.validateTemplate({ ...m.emptyTemplate('sms'), name: 'x', key: 'x', content: { text: 'y'.repeat(1601) } })[
      'content.text'
    ],
    'tooLong'
  );
});

test('utils: provider credentials, send form, settings, messages, contacts, format', async () => {
  const pr = await load('utils/providers.mjs');
  assert.deepEqual(pr.validateCredentials('telegram', {}), { botToken: 'required' });
  assert.deepEqual(pr.validateCredentials('telegram', { botToken: '123456:abc' }), { botToken: 'invalid' });
  assert.deepEqual(pr.validateCredentials('telegram', {}, { botToken: true }), {});
  assert.equal(
    pr.validateCredentials('twilio', { accountSid: `AC${'a'.repeat(32)}`, authToken: 'b'.repeat(32) }).from,
    'required'
  );
  assert.deepEqual(pr.credentialPayload('seven', { apiKey: ' k ', signingKey: '', senderId: 'Shop' }), {
    apiKey: 'k',
    senderId: 'Shop',
  });
  const echo = (id) => id;
  assert.equal(pr.webhookHint(echo, 'seven'), 'accounts.webhookUrl.seven', 'seven.io needs the JSON request method');
  assert.equal(pr.webhookHint(echo, 'twilio'), 'accounts.webhookUrl.twilio');
  assert.equal(pr.webhookHint(echo, 'meta'), 'accounts.webhookUrl.hint');

  // seven.io webhook registration card (issue #17).
  const explain = (code) => (code === 'PUBLIC_URL_MISSING' ? 'no url' : null);
  const reg = (extra) => ({ status: 'registered', code: null, managed: 2, conflict: false, ...extra });
  assert.deepEqual(pr.webhookRegistrationView(echo, null, explain), {
    tone: 'neutral',
    label: 'accounts.webhook.notRegistered',
    detail: 'accounts.webhook.notTested',
    canRemove: false,
    conflict: null,
  });
  let view = pr.webhookRegistrationView(echo, reg(), explain);
  assert.deepEqual(
    [view.tone, view.label, view.detail, view.canRemove],
    ['success', 'accounts.webhook.registered', 'accounts.webhook.registered.detail', true]
  );
  view = pr.webhookRegistrationView(echo, reg({ managed: 0, conflict: true }), explain);
  assert.equal(view.detail, 'accounts.webhook.registered.foreign', 'hooks made elsewhere are named as such');
  assert.equal(view.canRemove, false, 'only hooks MessageGate created can be removed');
  assert.equal(view.conflict, 'accounts.webhook.conflict');
  view = pr.webhookRegistrationView(echo, reg({ status: 'skipped', code: 'PUBLIC_URL_MISSING', managed: 0 }), explain);
  assert.deepEqual([view.tone, view.detail], ['warning', 'no url']);
  const fmt = (id, fallback, values) => (values ? `${id}:${values.reason}` : id);
  view = pr.webhookRegistrationView(fmt, reg({ status: 'failed', code: 'SEVEN_900' }), explain);
  assert.deepEqual(
    [view.tone, view.detail, view.canRemove],
    ['danger', 'accounts.webhook.failed.detail:SEVEN_900', true]
  );
  assert.equal(pr.webhookRegistrationView(echo, reg({ status: 'removed', managed: 0 }), explain).tone, 'neutral');

  // Held by Meta (issue #18): no admin action while Meta decides.
  const heldActions = (await load('utils/messages.mjs')).messageActions;
  assert.deepEqual(heldActions({ status: 'held', hasPayload: true }), {
    retry: false,
    retryBlockedBy: null,
    retryNeedsConfirm: false,
    discard: false,
    markSent: false,
  });
  // Another channel took over: sending again needs a confirmation.
  assert.equal(heldActions({ status: 'failed', hasPayload: true }).retryNeedsConfirm, false);
  assert.equal(heldActions({ status: 'failed', hasPayload: true, takenOver: true }).retryNeedsConfirm, true);
  // channels.js is an ES module without imports in a CommonJS package.
  const ch = await import(
    `data:text/javascript,${encodeURIComponent(fs.readFileSync(path.join(ADMIN, 'utils/channels.js'), 'utf8'))}`
  );
  assert.ok(ch.MESSAGE_STATUSES.includes('held'));
  assert.equal(ch.statusLabels(echo).held, 'status.held');
  assert.equal(ch.eventLabels(echo).released, 'event.released');

  const { validateSend } = await load('utils/send.mjs');
  assert.deepEqual(validateSend({ to: '', isText: true, text: '' }), { to: 'required', text: 'required' });
  assert.deepEqual(validateSend({ to: 'abc', isText: false, template: '' }), { to: 'phone', template: 'content' });
  assert.deepEqual(
    validateSend({ to: '+49 151 2345678', isText: false, template: 't', variables: {} }, [
      { name: 'a' },
      { name: 'b', required: false },
    ]),
    { 'var.a': 'required' }
  );

  const s = await load('utils/settings.mjs');
  const valid = {
    defaultCountry: 'DE',
    routing: { defaultChain: ['whatsapp'], rules: [] },
    fallback: { emailEnabled: false, emailTemplateReferenceId: null },
    lookup: { enabled: false, accountId: null, cacheDays: 30, monthlyBudget: 500 },
    retention: { messageDays: 90, receiptDays: 7 },
    attachments: { linkTtlHours: 72 },
    inbound: { retentionDays: 90, replyWindowHours: 72 },
    inboundMedia: { storage: 'media-library', maxMb: 25, allowedTypes: [] },
    outgoingWebhook: { enabled: false, url: null, events: [] },
  };
  assert.deepEqual(s.validateSettings(valid), {});
  const wait = (minutes) =>
    s.validateSettings({ ...valid, routing: { ...valid.routing, nextChannelAfterMinutes: minutes } });
  assert.deepEqual([wait(0), wait(1440)], [{}, {}]);
  assert.equal(wait(-1)['routing.nextChannelAfterMinutes'], 'range');
  assert.equal(wait(1441)['routing.nextChannelAfterMinutes'], 'range');
  // SMS keeps its place behind the messengers, email behind everything.
  assert.deepEqual(s.smsLast(['sms', 'email', 'whatsapp', 'rcs']), ['whatsapp', 'rcs', 'sms', 'email']);
  assert.equal(s.isSmsLast(['whatsapp', 'sms', 'telegram']), false, 'an order an older version saved');
  assert.equal(s.isSmsLast(['whatsapp', 'telegram']), true);
  const chain = ['rcs', 'whatsapp', 'sms'];
  assert.deepEqual(
    [s.canMove(chain, 0, -1), s.canMove(chain, 0, 1), s.canMove(chain, 1, 1), s.canMove(chain, 2, -1)],
    [false, true, false, false]
  );
  assert.deepEqual(s.newRule().chain, ['rcs', 'whatsapp', 'telegram', 'sms']);
  assert.equal(
    s.validateSettings({ ...valid, outgoingWebhook: { enabled: true, url: null, events: [] } })['outgoingWebhook.url'],
    'required'
  );
  assert.equal(
    s.validateSettings({ ...valid, outgoingWebhook: { enabled: true, url: 'http://x.example', events: [] } })[
      'outgoingWebhook.url'
    ],
    'https'
  );
  assert.equal(
    s.validateSettings({ ...valid, lookup: { ...valid.lookup, hlrEnabled: true } })['lookup.hlrAccountId'],
    'required'
  );
  assert.equal(
    s.validateSettings({ ...valid, inboundMedia: { ...valid.inboundMedia, maxMb: 101 } })['inboundMedia.maxMb'],
    'range'
  );
  assert.equal(
    s.validateSettings({ ...valid, retention: { messageDays: 0, receiptDays: 91 } })['retention.receiptDays'],
    'range'
  );
  // Meta retries webhooks for up to 7 days: fewer receipt days are refused.
  assert.equal(
    s.validateSettings({ ...valid, retention: { messageDays: 90, receiptDays: 6 } })['retention.receiptDays'],
    'range'
  );
  assert.equal(
    s.validateSettings({ ...valid, lookup: { ...valid.lookup, enabled: true } })['lookup.accountId'],
    'required'
  );
  assert.deepEqual(s.moveInChain(['a', 'b', 'c'], 0, 1), ['b', 'a', 'c']);
  assert.deepEqual(s.moveInChain(['a', 'b'], 0, -1), ['a', 'b']);
  assert.equal(s.newRule([{ id: 'rule_1' }]).id, 'rule_2');

  const msg = await load('utils/messages.mjs');
  assert.deepEqual(msg.messageActions({ status: 'uncertain', hasPayload: true }), {
    retry: true,
    retryBlockedBy: null,
    retryNeedsConfirm: true,
    discard: true,
    markSent: true,
  });
  assert.equal(msg.messageActions({ status: 'failed', hasPayload: false }).retryBlockedBy, 'payload');
  assert.equal(msg.messageActions({ status: 'queued', phase: 'sending' }).discard, false);
  assert.equal(msg.messageActions({ status: 'delivered' }).retry, false);
  assert.deepEqual(
    msg.progressSteps({ sentAt: 1, deliveredAt: 2, readAt: null }).map((x) => x.done),
    [true, true, false]
  );

  const c = await load('utils/contacts.mjs');
  assert.equal(c.lastActivityAt({ lastActivity: { inboundAt: 5, deliveredAt: 9, readAt: null } }), 9);
  assert.equal(c.lastActivityAt({}), null);
  assert.equal(c.channelState({ whatsapp: { reachability: 'unreachable' } }, 'whatsapp'), 'unreachable');
  assert.equal(c.channelState({ suppressions: [{ channel: 'sms', until: null }] }, 'sms'), 'blocked');
  assert.equal(c.channelState({ consent: { sms: { status: 'granted' } } }, 'sms'), 'ok');
  assert.equal(
    c.exportFileName({ id: 'abc123' }, Date.UTC(2026, 10, 11)),
    'messagegate-contact-abc123-2026-11-11.json'
  );

  const f = await load('utils/format.mjs');
  assert.equal(f.formatRate(0.875, 'en'), '87.5%');
  assert.equal(f.formatRate(null), '–');
  const r = f.rangeFor('7d', Date.UTC(2026, 10, 11, 12));
  assert.ok(r.to > r.from && r.to - r.from > 6 * 86_400_000);
});

test('templates: the editor explains what a Meta status means for sending', async () => {
  const { approvalHelp } = await load('utils/templates.mjs');
  const en = read('en');
  const t = (id, fallback) => {
    assert.equal(en[id], fallback, `${id} default differs from en.json`);
    return fallback;
  };
  for (const status of ['PENDING', 'FLAGGED', 'PAUSED', 'DISABLED', 'ARCHIVED'])
    assert.ok(approvalHelp(t, status), status);
  assert.match(approvalHelp(t, 'FLAGGED'), /can still be sent/);
  assert.match(approvalHelp(t, 'PAUSED'), /does not send it/);
  for (const status of ['APPROVED', 'DRAFT', 'REJECTED']) assert.equal(approvalHelp(t, status), null, status);
});

test('reasons: every provider error code MessageGate classifies has a plain-language explanation', async () => {
  // reasons.js is an ES module without imports in a CommonJS package.
  const source = fs.readFileSync(path.join(ADMIN, 'utils/reasons.js'), 'utf8');
  const { reasonText } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  const en = read('en');
  const t = (id, fallback) => {
    assert.equal(en[id], fallback, `${id} default differs from en.json`);
    return fallback;
  };
  // The codes the adapters map to a retry decision or an account problem
  // (server/src/adapters/*.js), plus the documented delivery-report codes.
  const codes = [
    ...[1, 2, 3, 4, 10, 100, 190, 200, 80007, 130429, 131000, 131005, 131008, 131009, 131026, 131030, 131031]
      .concat([131042, 131047, 131048, 131049, 131050, 131053, 131056, 132000, 132001, 132015, 132016, 133010, 133016])
      .concat([130403, 131016, 131057, 131062, 133004])
      .map((c) => `META_${c}`),
    ...[20003, 20429, 21211, 21212, 21408, 21606, 21610, 21611, 21612, 21614, 30003, 30004, 30005, 30006, 30007]
      .concat([30008, 30034, 63035, 63036])
      .map((c) => `TWILIO_${c}`),
    ...[201, 202, 305, 401, 402, 403, 407001, 407002, 407003, 407004, 407005, 500, 501, 600, 901, 902, 903]
      .map((c) => `SEVEN_${c}`)
      .concat(['SEVEN_AUTH', 'SEVEN_900', 'SEVEN_NOTDELIVERED', 'SEVEN_EXPIRED', 'SEVEN_REJECTED', 'SEVEN_FAILED']),
    'META_HELD_FOR_QUALITY_ASSESSMENT',
    'META_PAUSED',
    'PHONE_REQUIRED',
    'MARKETING_STOPPED',
    'PUBLIC_URL_MISSING',
    'PUBLIC_URL_NOT_PUBLIC',
    'WEBHOOK_BUSY',
    'SEVEN_HOOKS',
    'TG_400',
    'TG_401',
    'TG_403',
    'TG_404',
    'TG_429',
  ];
  const missing = codes.filter((code) => !reasonText(t, code));
  assert.deepEqual(missing, [], 'codes without an explanation');
});

test('providers: Twilio asks for the sender first and keeps rarely needed keys under "Advanced settings"', async () => {
  const pr = await load('utils/providers.mjs');
  for (const channel of ['sms', 'rcs']) {
    const fields = pr.fieldsFor('twilio', channel);
    const names = fields.map((f) => f.name);
    const advanced = fields.filter((f) => f.advanced).map((f) => f.name);
    assert.deepEqual(advanced, ['apiKeySid', 'apiKeySecret', 'webhookKeyId', 'webhookKeySecret']);
    assert.ok(
      fields.every((f) => !f.advanced || !f.required),
      'advanced fields are optional'
    );
    assert.ok(
      names.indexOf('messagingServiceSid') < names.indexOf('apiKeySid'),
      `${channel}: the sender comes before the optional keys`
    );
  }
  const fields = pr.fieldsFor('twilio', 'sms');
  assert.equal(pr.advancedOpen(fields, {}), false, 'collapsed for a new account');
  assert.equal(pr.advancedOpen(fields, { webhookKeyId: 'webhooks_sharedkey_x' }), true, 'open when a value is set');
  assert.equal(pr.advancedOpen(fields, {}, { apiKeySecret: true }), true, 'open when a secret is stored');
  assert.equal(pr.advancedOpen(fields, {}, {}, { webhookKeySecret: 'invalid' }), true, 'open when it holds an error');
  assert.equal(pr.advancedOpen(fields, {}, {}, { accountSid: 'required' }), false, 'other errors keep it closed');
  assert.equal(pr.advancedOpen(pr.fieldsFor('seven'), { apiKey: 'x' }), false, 'providers without advanced fields');
});

test('the phone filter reads its plus sign back from the address bar', async () => {
  const { phoneFilter } = await load('utils/contacts.mjs');
  // Strapi writes "?phone=+49 …" unencoded, and a "+" in a query string means a space.
  const read = new URLSearchParams('phone=+49 1555 0100103').get('phone');
  assert.equal(read, ' 49 1555 0100103');
  assert.equal(phoneFilter(read), '+49 1555 0100103');
  assert.equal(phoneFilter('+49 1555 0100103'), '+49 1555 0100103');
  assert.equal(phoneFilter('0151 2345678'), '0151 2345678');
  for (const none of [undefined, null, '', ['+49']]) assert.equal(phoneFilter(none), '');
});
