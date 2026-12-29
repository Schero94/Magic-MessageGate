'use strict';

/**
 * WhatsApp through Twilio beside Meta: accounts, reviews, choice of the
 * provider per message, window messages and replies. The fake Twilio refuses
 * what the real one refuses: unknown Content resources, missing, empty or
 * multi-line variables.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { startFakeProviders } = require('./helpers/fake-providers');
const { scenario } = require('./helpers/scenario');
const { makeCore, addAccount, sqliteKnex, CREDS, PHONE, PHONE2 } = require('./helpers/core');
const { memoryFiles } = require('./helpers/files');
const { signTwilio } = require('../server/src/utils/signatures');
const { ensureSchema } = require('../server/src/store/schema');
const { DEFAULTS } = require('../server/src/core/settings');

const NUMBER = '+4930111111';
const SERVICE = `MG${'c'.repeat(32)}`;
const OWNER = CREDS.twilio.accountSid;
const LOGIN = { accountSid: OWNER, authToken: CREDS.twilio.authToken };
const MINUTE = 60_000;
const DAY = 86_400_000;

let fake;
test.before(async () => {
  fake = await startFakeProviders();
});
test.after(() => fake.close());
test.beforeEach(() => fake.reset());

/** @param {object} core @param {object} [config] @param {object} [fields] */
const twilioAccount = (core, config = {}, fields = {}) =>
  core.accounts.create({
    channel: 'whatsapp',
    provider: 'twilio',
    name: 'WhatsApp (Twilio)',
    config: { ...LOGIN, from: NUMBER, ...config },
    ...fields,
  });

/** Meta's decision on every template handed in. @param {string} status @param {string} [reason] */
function decide(status, reason = '') {
  for (const content of fake.twilioContents.values())
    if (content.approval) Object.assign(content.approval, { status, rejection_reason: reason });
}

/**
 * Core with one Twilio WhatsApp number, a contact with consent and a clock.
 *
 * @param {object} [options]
 * @returns {Promise<object>}
 */
async function twilioOnly(options = {}) {
  let now = Date.now();
  const files = memoryFiles();
  const core = await makeCore({ providers: fake.providers, now: () => now, files, ...options });
  core.files = files;
  core.tick = (ms) => (now += ms);
  await core.settings.save({ ...DEFAULTS, requireConsent: false, ...options.settings }, 0);
  core.twilio = await twilioAccount(core, options.account);
  core.contact = (await core.contacts.upsertByPhone(PHONE, { country: 'DE' })).row;
  return core;
}

/** @param {object} core @param {object} [extra] */
const template = (core, extra = {}) =>
  core.templates.create({
    key: 'order_shipped',
    channel: 'whatsapp',
    language: 'de',
    name: 'Bestellung unterwegs',
    category: 'UTILITY',
    parameterFormat: 'named',
    content: { body: 'Hallo {{name}}, Bestellung {{order}} ist unterwegs.' },
    variables: [
      { name: 'name', example: 'Ana' },
      { name: 'order', example: 'A-1' },
    ],
    ...extra,
  });

/** @param {object} core @param {object} [extra] */
async function approved(core, extra) {
  const created = await template(core, extra);
  await core.submitTemplate(created.id, core.twilio.id);
  decide('approved');
  core.tick(5 * MINUTE);
  await core.twilioTemplates.poll();
  return core.templates.toDto(await core.templates.getRow(created.id));
}

/** @param {object} core @returns {Promise<object>} DTO of the Twilio account. */
const dtoOf = async (core) => (await core.accounts.list()).find((a) => a.id === core.twilio.id);

/** Runs the outbox until nothing is due. @param {object} core */
async function drain(core) {
  for (let i = 0; i < 20; i += 1) if (!(await core.outbox.tick()).claimed) return;
}

/**
 * Signed Twilio webhook.
 *
 * @param {object} core
 * @param {object} account - Account DTO whose address Twilio calls.
 * @param {object} fields
 */
async function hook(core, account, fields) {
  const row = await core.accounts.getRow(account.id);
  const url = `https://cms.example.test/api/magic-messagegate/webhooks/twilio/${row.webhook_path}`;
  const params = { AccountSid: OWNER, ...fields };
  const headers = { 'x-twilio-signature': signTwilio(url, params, LOGIN.authToken) };
  return core.webhooks.twilio(row, { headers, params, url });
}

let sids = 0;
const sid = () => `SM${(sids += 1).toString(16).padStart(32, 'f')}`;
/** Inbound WhatsApp message to our number. */
const inbound = (fields) => ({ MessageSid: sid(), From: `whatsapp:${PHONE}`, To: `whatsapp:${NUMBER}`, ...fields });
const vars = { name: 'Ana', order: 'A-1' };

/** A message for all channels with three answers. @param {string} kind @param {object} [message] */
const question = (kind, message = {}) => ({
  key: 'appointment',
  language: 'de',
  name: 'Termin',
  channels: ['whatsapp'],
  message: {
    title: 'Dein Termin',
    text: 'Hallo {{name}},\npasst *{{date}}*?',
    footer: 'Autohaus Muster',
    answers: {
      kind,
      options: [
        { title: 'Ja', payload: 'yes' },
        { title: 'Nein', payload: 'no' },
        { title: 'Verschieben', payload: 'move' },
      ],
    },
    ...message,
  },
  variables: [
    { name: 'name', example: 'Ana' },
    { name: 'date', example: 'Montag' },
  ],
});

test('accounts: WhatsApp takes Meta and Twilio, the sender must be a number', async () => {
  const core = await makeCore({ providers: fake.providers });
  await assert.rejects(twilioAccount(core, { from: 'Shop' }), (e) => e.details.field === 'from');
  await assert.rejects(
    core.accounts.create({ channel: 'whatsapp', provider: 'seven', name: 'x', config: CREDS.seven }),
    (e) => e.details.field === 'provider'
  );
  const account = await twilioAccount(core);
  await assert.rejects(
    core.accounts.update(account.id, { config: { from: 'Shop' } }),
    (e) => e.details.field === 'from'
  );
  await addAccount(core, 'meta');
  assert.equal((await core.accounts.forChannel('whatsapp')).length, 2);
});

test('accounts: a further channel takes over the login of a Twilio account, secrets stay on the server', async () => {
  const core = await makeCore({ providers: fake.providers });
  const sms = await addAccount(core, 'twilio');
  const input = { channel: 'whatsapp', provider: 'twilio', name: 'WhatsApp', config: { from: NUMBER } };
  const created = await core.accounts.create({ ...input, loginFrom: sms.id });
  const config = core.accounts.configOf(await core.accounts.getRow(created.id));
  assert.equal(config.authToken, LOGIN.authToken);
  assert.equal(config.from, NUMBER, 'the sender is its own');
  assert.ok(!JSON.stringify(created).includes(LOGIN.authToken));
  await assert.rejects(core.accounts.create(input), { code: 'CONFIG_INVALID' });
  const telegram = await addAccount(core, 'telegram');
  for (const loginFrom of [telegram.id, 'nothing'])
    await assert.rejects(core.accounts.create({ ...input, loginFrom }), (e) => e.details.field === 'loginFrom');
  await assert.rejects(
    core.accounts.create({ channel: 'sms', provider: 'seven', name: 'x', config: {}, loginFrom: sms.id }),
    (e) => e.details.field === 'loginFrom'
  );
});

test('accounts: "Test connection" finds the number, fills an empty webhook and never replaces a foreign one', async () => {
  const core = await twilioOnly();
  const sender = { sid: `XE${'1'.repeat(32)}`, sender_id: `whatsapp:${NUMBER}`, status: 'ONLINE', webhook: {} };
  const unknown = await core.accounts.testConnection(core.twilio.id);
  assert.deepEqual([unknown.ok, unknown.code], [false, 'TWILIO_63007'], 'no such number');

  fake.twilioSenders.push(sender);
  sender.webhook.status_callback_url = 'https://other.example.test/status';
  const first = await core.accounts.testConnection(core.twilio.id);
  assert.deepEqual(first.info.sender, { status: 'ONLINE', webhook: 'ours' });
  const row = await core.accounts.getRow(core.twilio.id);
  assert.equal(
    sender.webhook.callback_url,
    `https://cms.example.test/api/magic-messagegate/webhooks/twilio/${row.webhook_path}`
  );
  assert.equal(sender.webhook.status_callback_url, 'https://other.example.test/status', 'kept');
  assert.equal((await dtoOf(core)).whatsappSender.webhook, 'ours');

  sender.webhook.callback_url = 'https://other.example.test/in';
  const foreign = await core.accounts.testConnection(core.twilio.id);
  assert.deepEqual([foreign.ok, foreign.info.sender.webhook], [true, 'other']);
  assert.equal(sender.webhook.callback_url, 'https://other.example.test/in');

  sender.status = 'OFFLINE';
  const offline = await core.accounts.testConnection(core.twilio.id);
  assert.deepEqual([offline.ok, offline.code], [false, 'WHATSAPP_SENDER_OFFLINE']);

  fake.queue('twilio.senders', { status: 401, json: { code: 20003 } });
  const denied = await core.accounts.testConnection(core.twilio.id);
  assert.deepEqual([denied.ok, denied.info.sender.webhook], [true, 'unknown'], 'the login itself works');
});

test('review: handed in, asked for, approved and sent with numbered variables', async () => {
  const core = await twilioOnly();
  const created = await template(core);
  const waiting = await core.submitTemplate(created.id, core.twilio.id);
  assert.equal(waiting.approvalStatus, 'PENDING');
  assert.equal(fake.of('twilio.review')[0].json.category, 'UTILITY');
  assert.match(fake.of('twilio.review')[0].json.name, /^order_shipped_v1_[0-9a-f]{6}$/);
  assert.equal(await core.twilioTemplates.poll(), 0, 'not yet due');
  await assert.rejects(
    core.sender.send({ to: PHONE, channel: 'whatsapp', template: 'order_shipped', variables: vars }),
    {
      code: 'TEMPLATE_NOT_APPROVED',
    }
  );

  decide('approved');
  core.tick(5 * MINUTE);
  assert.equal(await core.twilioTemplates.poll(), 1);
  assert.deepEqual(core.events.filter((e) => e.name === 'messagegate.template.status-changed').at(-1).payload, {
    name: 'order_shipped',
    language: 'de',
    status: 'APPROVED',
    provider: 'twilio',
    at: core.ctx.now(),
  });
  const sent = await core.sender.send({
    to: PHONE,
    template: 'order_shipped',
    variables: { name: 'Ana\nM', order: '7' },
  });
  assert.equal(sent.channel, 'whatsapp');
  await drain(core);
  const { form } = fake.of('twilio.send')[0];
  assert.equal(form.To, `whatsapp:${PHONE}`);
  assert.equal(form.From, `whatsapp:${NUMBER}`);
  assert.deepEqual(JSON.parse(form.ContentVariables), { 1: 'Ana M', 2: '7' });
  assert.match(form.StatusCallback, /webhooks\/twilio\//);
  const { provider_message_id: id } = await core.knex('mg_messages').first();
  await hook(core, core.twilio, { MessageSid: id, MessageStatus: 'delivered' });
  await hook(core, core.twilio, { MessageSid: id, MessageStatus: 'read' });
  assert.equal((await core.knex('mg_messages').first()).status, 'read');
});

test('review: a rejection keeps its reason; the next attempt gets a new name', async () => {
  const core = await twilioOnly();
  const created = await template(core);
  await core.submitTemplate(created.id, core.twilio.id);
  decide('rejected', 'INVALID_FORMAT');
  core.tick(5 * MINUTE);
  await core.twilioTemplates.poll();
  const dto = core.templates.toDto(await core.templates.getRow(created.id));
  assert.equal(dto.approvalStatus, 'REJECTED');
  assert.equal(dto.rejectionReason, 'INVALID_FORMAT');
  assert.deepEqual(
    dto.approvals.map((a) => [a.provider, a.status]),
    [['twilio', 'REJECTED']]
  );
  core.tick(DAY);
  assert.equal(await core.twilioTemplates.poll(), 0, 'final');
  await core.submitTemplate(created.id, core.twilio.id);
  const [a, b] = fake.of('twilio.review').map((r) => r.json.name);
  assert.notEqual(a, b);
});

test('review: a refused request leaves nothing behind at Twilio', async () => {
  const core = await twilioOnly();
  const created = await template(core);
  fake.queue('twilio.review', { status: 400, json: { code: 63039, message: 'x' } });
  await assert.rejects(core.submitTemplate(created.id, core.twilio.id), (e) => {
    assert.equal(e.code, 'PROVIDER_ERROR');
    return e.details.reason === 'TWILIO_63039';
  });
  assert.equal(fake.twilioContents.size, 0);
  assert.equal(core.templates.toDto(await core.templates.getRow(created.id)).approvalStatus, 'DRAFT');
});

test('review: editing the text while Twilio answers does not approve the new text', async () => {
  const core = await twilioOnly();
  const created = await template(core);
  fake.handle('twilio.review', () => undefined);
  const submit = core.twilioTemplates.submit;
  // The edit lands between creating the resource and storing the answer.
  const before = core.ctx.fetchImpl;
  core.ctx.fetchImpl = async (url, init) => {
    if (String(url).endsWith('/ApprovalRequests/whatsapp'))
      await core.templates.update(created.id, { content: { body: 'Neuer Text {{name}} {{order}}' } });
    return before(url, init);
  };
  await assert.rejects(submit(created.id, await core.accounts.getRow(core.twilio.id)), { code: 'STATE_CHANGED' });
  core.ctx.fetchImpl = before;
  assert.equal(fake.twilioContents.size, 0);
});

test('review: a changed text needs a new approval at Twilio, a new name of the template does not', async () => {
  const core = await twilioOnly();
  const dto = await approved(core);
  assert.equal(dto.approvalStatus, 'APPROVED');
  const renamed = await core.templates.update(dto.id, { name: 'Anders' });
  assert.equal(renamed.approvalStatus, 'APPROVED');
  const changed = await core.templates.update(dto.id, { content: { body: 'Anders {{name}} {{order}}' } });
  assert.equal(changed.approvalStatus, 'DRAFT');
  assert.deepEqual(changed.approvals, []);
});

test('review: only one process asks Twilio, and two processes may store answers at once', async () => {
  const core = await twilioOnly();
  const created = await template(core);
  await core.submitTemplate(created.id, core.twilio.id);
  decide('approved');
  core.tick(5 * MINUTE);
  const other = await makeCore({ knex: core.knex, providers: fake.providers, now: core.ctx.now, nodeId: 'other' });
  const asked = await Promise.all([core.twilioTemplates.poll(), other.twilioTemplates.poll()]);
  assert.deepEqual(asked.filter((n) => n !== null).length, 1);
  assert.equal(fake.count('twilio.reviewStatus'), 1);
});

test('both providers: each has its own approval, the first account in order sends, the other takes over', async () => {
  const core = await twilioOnly();
  const meta = await addAccount(core, 'meta', { fields: { priority: 10 } });
  const created = await template(core);
  await core.submitTemplate(created.id, meta.id);
  await core.submitTemplate(created.id, core.twilio.id);
  const row = await core.templates.getRow(created.id);
  const send = async () => {
    await core.sender.send({ to: PHONE, template: 'order_shipped', variables: vars });
    await drain(core);
  };
  // Only Twilio has approved: Meta comes first in the order, but may not send it.
  decide('approved');
  core.tick(5 * MINUTE);
  await core.twilioTemplates.poll();
  let dto = core.templates.toDto(await core.templates.getRow(created.id));
  assert.equal(dto.approvalStatus, 'APPROVED');
  assert.deepEqual(
    dto.approvals.map((a) => [a.provider, a.status]),
    [
      ['meta', 'PENDING'],
      ['twilio', 'APPROVED'],
    ]
  );
  await send();
  assert.deepEqual([fake.count('meta.send'), fake.count('twilio.send')], [0, 1]);

  // Both have approved: the order decides, and an outage moves to the other.
  await core.templates.applyProviderEvent({ name: row.key, language: 'de', status: 'APPROVED' });
  await send();
  assert.deepEqual([fake.count('meta.send'), fake.count('twilio.send')], [1, 1]);
  fake.queue('meta.send', { status: 401, json: { error: { code: 190, message: 'x' } } });
  await send();
  assert.deepEqual([fake.count('meta.send'), fake.count('twilio.send')], [2, 2], 'Twilio takes over');
  assert.deepEqual(JSON.parse(fake.of('twilio.send')[1].form.ContentVariables), { 1: 'Ana', 2: 'A-1' });
  const [last] = await core.knex('mg_messages').orderBy('id', 'desc').limit(1);
  assert.equal(last.status, 'sent');

  const preview = await core.sender.preview({
    to: PHONE,
    template: 'order_shipped',
    variables: vars,
    accountId: core.twilio.id,
  });
  assert.equal(preview.account.provider, 'twilio');
});

test('both providers: an account the template is not approved for is refused when it is asked for', async () => {
  const core = await twilioOnly();
  const meta = await addAccount(core, 'meta');
  await approved(core);
  const input = { to: PHONE, channel: 'whatsapp', template: 'order_shipped', variables: vars };
  await assert.rejects(core.sender.send({ ...input, accountId: meta.id }), { code: 'TEMPLATE_NOT_APPROVED' });
  assert.equal((await core.sender.send({ ...input, accountId: core.twilio.id })).channel, 'whatsapp');
  // The approval is lost between queuing and sending: no other account may take it.
  await core.accounts.update(core.twilio.id, { isActive: false });
  await core.knex('mg_messages').update({ account_id: null });
  await drain(core);
  const [message] = await core.knex('mg_messages');
  assert.deepEqual([message.status, message.error_code], ['failed', 'TEMPLATE_NOT_APPROVED']);
  assert.equal(fake.count('meta.send'), 0);
});

test('template: an empty value stops only the Twilio way, and is an error when it is the only one', async () => {
  const core = await twilioOnly();
  const optional = {
    variables: [
      { name: 'name', example: 'Ana' },
      { name: 'order', example: 'A-1', required: false },
    ],
  };
  const dto = await approved(core, optional);
  const input = { to: PHONE, channel: 'whatsapp', template: 'order_shipped', variables: { name: 'Ana' } };
  await assert.rejects(core.sender.send(input), (e) => e.code === 'MISSING_VARIABLE' && e.details.field === 'order');
  const meta = await addAccount(core, 'meta', { fields: { priority: 900 } });
  await core.submitTemplate(dto.id, meta.id);
  await core.templates.applyProviderEvent({ name: 'order_shipped', language: 'de', status: 'APPROVED' });
  await core.sender.send(input);
  await drain(core);
  assert.deepEqual([fake.count('meta.send'), fake.count('twilio.send')], [1, 0]);
});

test('template: Meta stopping it at Twilio is learned from the failed message', async () => {
  const core = await twilioOnly();
  const dto = await approved(core);
  await core.sender.send({ to: PHONE, template: 'order_shipped', variables: vars });
  await drain(core);
  const { provider_message_id: id } = await core.knex('mg_messages').first();
  await hook(core, core.twilio, { MessageSid: id, MessageStatus: 'failed', ErrorCode: '63041' });
  await drain(core);
  const paused = core.templates.toDto(await core.templates.getRow(dto.id));
  assert.equal(paused.approvalStatus, 'PAUSED');
  core.tick(61 * MINUTE);
  await core.twilioTemplates.poll();
  assert.equal(core.templates.toDto(await core.templates.getRow(dto.id)).approvalStatus, 'APPROVED', 'back again');
});

test('sync: updates own templates, takes over authentication templates and notices deleted ones', async () => {
  const core = await twilioOnly();
  const dto = await approved(core);
  const second = await template(core, { key: 'second' });
  await core.submitTemplate(second.id, core.twilio.id);
  const auth = (n, name, status) =>
    fake.twilioContents.set(`HX${String(n).repeat(32)}`, {
      sid: `HX${String(n).repeat(32)}`,
      friendly_name: name,
      language: 'de',
      variables: { 1: '123456' },
      types: {
        'whatsapp/authentication': { add_security_recommendation: true, code_expiration_minutes: 5, actions: [] },
      },
      approval: { name, category: 'AUTHENTICATION', content_type: 'whatsapp/authentication', status },
    });
  auth(1, 'login_code', 'approved');
  auth(2, 'login_code', 'rejected');
  auth(3, 'Not A Key', 'approved');
  auth(4, 'draft_code', 'unsubmitted');
  const [own] = dto.approvals;
  fake.twilioContents.delete(own.contentSid);
  core.tick(MINUTE);
  const result = await core.syncTemplates(core.twilio.id);
  assert.equal(result.imported, 1);
  assert.equal(core.templates.toDto(await core.templates.getRow(dto.id)).approvalStatus, 'DELETED');
  assert.equal(core.templates.toDto(await core.templates.getRow(second.id)).approvalStatus, 'PENDING');

  const code = core.templates.toDto(await core.templates.resolve('whatsapp', 'login_code', 'de'));
  assert.equal(code.approvalStatus, 'APPROVED');
  assert.equal(code.category, 'AUTHENTICATION');
  const [variable] = code.variables;
  await core.sender.send({
    to: PHONE,
    channel: 'whatsapp',
    template: 'login_code',
    variables: { [variable.name]: '482913' },
    transactional: true,
  });
  await drain(core);
  const { form } = fake.of('twilio.send')[0];
  assert.equal(form.ContentSid, `HX${'1'.repeat(32)}`);
  assert.deepEqual(JSON.parse(form.ContentVariables), { 1: '482913' });
  assert.equal(
    await core
      .knex('mg_templates')
      .where('key', 'login_code')
      .count({ n: '*' })
      .then(([r]) => Number(r.n)),
    1
  );
  await assert.rejects(core.submitTemplate(code.id, core.twilio.id), { code: 'AUTH_TEMPLATE_FROM_META' });
});

test('sync: an incomplete list deletes nothing', async () => {
  const core = await twilioOnly();
  const dto = await approved(core);
  core.tick(MINUTE);
  fake.queue('twilio.contents', {
    status: 200,
    json: { contents: [], meta: { next_page_url: 'https://x.test/?PageToken=a' } },
  });
  fake.queue('twilio.contents', { status: 500, json: {} });
  await assert.rejects(core.syncTemplates(core.twilio.id), { code: 'PROVIDER_ERROR' });
  assert.equal(core.templates.toDto(await core.templates.getRow(dto.id)).approvalStatus, 'APPROVED');
});

test('media header: the file goes along, a file on another domain cannot', async () => {
  const core = await twilioOnly();
  const image = core.files.add({
    mime: 'image/png',
    size: 20,
    ext: '.png',
    name: 'box.png',
    url: 'https://cms.example.test/uploads/box.png',
  });
  const other = core.files.add({
    mime: 'image/png',
    size: 20,
    ext: '.png',
    name: 'cdn.png',
    url: 'https://cdn.example.test/cdn.png',
  });
  await approved(core, {
    content: {
      header: { format: 'IMAGE', fileId: image },
      body: 'Hallo {{name}}, Bestellung {{order}} ist unterwegs.',
      footer: 'Shop',
    },
  });
  const input = { to: PHONE, channel: 'whatsapp', template: 'order_shipped', variables: vars };
  await core.sender.send(input);
  await drain(core);
  assert.ok(Object.values(JSON.parse(fake.of('twilio.send')[0].form.ContentVariables)).includes('uploads/box.png'));
  await assert.rejects(core.sender.send({ ...input, attachment: { fileId: other } }), {
    code: 'ATTACHMENT_UNSUPPORTED',
  });
});

test('files: a PDF over 16 MB goes through Meta or not at all, a smaller one through either', async () => {
  const core = await twilioOnly({ account: { from: NUMBER } });
  const pdf = (name, size) =>
    core.files.add({
      mime: 'application/pdf',
      size,
      ext: '.pdf',
      name,
      url: `https://cms.example.test/uploads/${name}`,
    });
  const small = pdf('small.pdf', 100);
  const large = pdf('large.pdf', 20 * 1024);
  const content = {
    header: { format: 'DOCUMENT', fileId: small },
    body: 'Hallo {{name}}, Bestellung {{order}} ist unterwegs.',
  };
  const created = await approved(core, { content });
  const send = async (fileId) => {
    await core.sender.send({ to: PHONE, template: 'order_shipped', variables: vars, attachment: { fileId } });
    await drain(core);
  };
  await send(small);
  assert.equal(fake.count('twilio.send'), 1);
  const input = { to: PHONE, channel: 'whatsapp', template: 'order_shipped', variables: vars };
  await assert.rejects(core.sender.send({ ...input, attachment: { fileId: large } }), { code: 'ATTACHMENT_TOO_LARGE' });

  // Twilio stays the first choice; only the large file needs Meta.
  await addAccount(core, 'meta', { fields: { priority: 200 } });
  await core.knex('mg_templates').where('document_id', created.id).update({ approval_status: 'APPROVED' });
  await send(large);
  assert.deepEqual([fake.count('meta.send'), fake.count('twilio.send')], [1, 1]);
  await send(small);
  assert.deepEqual([fake.count('meta.send'), fake.count('twilio.send')], [1, 2]);

  // Inside the window the number is given, so there is nothing to choose.
  await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
  const answer = { to: PHONE, channel: 'whatsapp', text: 'Bitte sehr' };
  await assert.rejects(core.sender.send({ ...answer, attachment: { fileId: large } }), {
    code: 'ATTACHMENT_TOO_LARGE',
  });
  await core.sender.send({ ...answer, attachment: { fileId: small } });
  await drain(core);
  assert.match(fake.of('twilio.send').at(-1).form.MediaUrl, /small\.pdf$/);
});

test('window: text, file and buttons through Twilio without approval, one resource per form', async () => {
  const core = await twilioOnly();
  const text = (value, extra) => core.sender.send({ to: PHONE, channel: 'whatsapp', text: value, ...extra });
  await assert.rejects(text('Hallo'), { code: 'WINDOW_CLOSED' });
  assert.equal((await hook(core, core.twilio, inbound({ Body: 'Hallo?' }))).status, 200);
  await text('Zeile 1\nZeile 2');
  await assert.rejects(text('x'.repeat(1601)), (e) => e.code === 'INVALID_REQUEST' && e.details.reason === 'too_long');
  const buttons = [
    { payload: 'yes', title: 'Ja' },
    { payload: 'no', title: 'Nein' },
  ];
  for (const word of ['eins', 'zwei', 'drei']) await text(`Frage ${word}\n\nPasst das?`, { buttons });
  await drain(core);
  const forms = fake.of('twilio.send').map((r) => r.form);
  assert.equal(forms.length, 4);
  assert.equal(forms.find((f) => f.Body).Body, 'Zeile 1\nZeile 2');
  const cards = forms.filter((f) => f.ContentSid);
  assert.equal(new Set(cards.map((f) => f.ContentSid)).size, 1);
  assert.equal(fake.count('twilio.content'), 1, 'the resource is made once');
  assert.deepEqual(cards.map((f) => JSON.parse(f.ContentVariables)['1']).sort(), [
    'Frage drei',
    'Frage eins',
    'Frage zwei',
  ]);
  const resource = JSON.stringify([...fake.twilioContents.values()]);
  assert.ok(!/Frage|Passt|Nein/.test(resource), 'no message text in the shared resource');

  core.tick(DAY + MINUTE);
  await assert.rejects(text('Zu spät'), { code: 'WINDOW_CLOSED' });
});

test('window: many first messages at once create one resource, also from two processes', async () => {
  const core = await twilioOnly();
  const other = await makeCore({ knex: core.knex, providers: fake.providers, now: core.ctx.now, nodeId: 'other' });
  for (let i = 0; i < 30; i += 1) {
    const phone = `+491515000${String(i).padStart(4, '0')}`;
    await hook(core, core.twilio, inbound({ From: `whatsapp:${phone}`, Body: 'Hi' }));
    const buttons = [{ payload: 'ok', title: 'Gut' }];
    await core.sender.send({ to: phone, channel: 'whatsapp', text: `Nachricht ${i}`, buttons });
  }
  fake.setDelay(20);
  await Promise.all([drain(core), drain(other)]);
  await drain(core);
  const sent = fake.of('twilio.send');
  assert.equal(new Set(sent.map((r) => r.form.To)).size, 30);
  assert.equal(sent.length, 30, 'nobody got it twice');
  assert.equal(
    await core
      .knex('mg_window_contents')
      .count({ n: '*' })
      .then(([r]) => Number(r.n)),
    1
  );
  assert.equal(fake.twilioContents.size, 1, 'a double was removed again');
});

test('window: a resource deleted at Twilio is made again', async () => {
  const core = await twilioOnly();
  await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
  const ask = () =>
    core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'Gut?', buttons: [{ payload: 'ok', title: 'Ja' }] });
  await ask();
  await drain(core);
  fake.twilioContents.clear();
  await ask();
  await drain(core);
  const rows = await core.knex('mg_messages');
  assert.deepEqual(
    rows.map((r) => r.status),
    ['sent', 'sent']
  );
  assert.equal(fake.count('twilio.content'), 2);
});

test('window: when the resource cannot be made nothing is sent, and a temporary error is tried again', async () => {
  const core = await twilioOnly();
  await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
  const ask = () =>
    core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'Gut?', buttons: [{ payload: 'ok', title: 'Ja' }] });
  fake.queue('twilio.content', { status: 503, json: {} });
  await ask();
  await drain(core);
  assert.equal((await core.knex('mg_messages').first()).status, 'queued');
  core.tick(2 * MINUTE);
  await drain(core);
  assert.equal((await core.knex('mg_messages').first()).status, 'sent');
  await core.knex('mg_window_contents').del();
  fake.queue('twilio.content', { status: 400, json: { code: 20001 } });
  await ask();
  await drain(core);
  const last = await core.knex('mg_messages').orderBy('id', 'desc').first();
  assert.deepEqual([last.status, last.error_code], ['failed', 'TWILIO_20001']);
});

test('window: it belongs to the number that was written to, with Meta and Twilio side by side', async () => {
  const core = await twilioOnly();
  await addAccount(core, 'meta', { fields: { priority: 10 } });
  await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
  await core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'Ja bitte?' });
  await drain(core);
  assert.deepEqual([fake.count('meta.send'), fake.count('twilio.send')], [0, 1]);
});

test('answers: a button press comes back with its payload and the message it belongs to', async () => {
  const core = await twilioOnly();
  await core.compositions.create(question('buttons'));
  await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
  await core.sender.send({ to: PHONE, template: 'appointment', variables: { name: 'Ana', date: 'Montag' } });
  await drain(core);
  const resource = [...fake.twilioContents.values()][0].types['whatsapp/card'];
  assert.equal(resource.actions.length, 3);
  const message = await core.knex('mg_messages').first();
  await hook(
    core,
    core.twilio,
    inbound({
      Body: 'Nein',
      ButtonPayload: 'no',
      ButtonText: 'Nein',
      OriginalRepliedMessageSid: message.provider_message_id,
    })
  );
  const answer = await core.knex('mg_inbound').orderBy('id', 'desc').first();
  assert.deepEqual(
    [answer.kind, answer.button_payload, answer.reply_to_message_id, answer.reply_match],
    ['button', 'no', message.id, 'quoted']
  );
});

for (const [name, fields, match] of [
  ['ListId and ListTitle', { ListId: 'move', ListTitle: 'Verschieben', Body: 'Verschieben' }, 'recent'],
  [
    'InteractiveData',
    {
      InteractiveData: JSON.stringify({ type: 'list_reply', list_reply: { id: 'move', title: 'Verschieben' } }),
      Body: '',
    },
    'recent',
  ],
  ['only the title', { Body: 'Verschieben' }, 'recent'],
  ['the title and the message it answers', { Body: 'Verschieben', quoted: true }, 'quoted'],
])
  test(`answers: an entry of a list is recognised from ${name}`, async () => {
    const core = await twilioOnly();
    await core.compositions.create(question('list'));
    await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
    await core.sender.send({ to: PHONE, template: 'appointment', variables: { name: 'Ana', date: 'Montag' } });
    await drain(core);
    assert.ok([...fake.twilioContents.values()][0].types['twilio/list-picker']);
    const message = await core.knex('mg_messages').first();
    const { quoted, ...params } = fields;
    if (quoted) params.OriginalRepliedMessageSid = message.provider_message_id;
    await hook(core, core.twilio, inbound(params));
    const answer = await core.knex('mg_inbound').orderBy('id', 'desc').first();
    assert.deepEqual(
      [answer.kind, answer.button_payload, answer.reply_to_message_id, answer.reply_match],
      ['button', 'move', message.id, match]
    );
  });

test('answers: ordinary text stays text, broken InteractiveData does no harm', async () => {
  const core = await twilioOnly();
  await core.compositions.create(question('list'));
  await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
  await core.sender.send({ to: PHONE, template: 'appointment', variables: { name: 'Ana', date: 'Montag' } });
  await drain(core);
  for (const params of [{ Body: 'Ja, aber später' }, { Body: '1' }, { Body: 'Hm', InteractiveData: '{"list_reply":' }])
    await hook(core, core.twilio, inbound(params));
  const kinds = await core.knex('mg_inbound').pluck('kind');
  assert.deepEqual(kinds, ['text', 'text', 'text', 'text']);
});

test('inbound: the number that was written to decides, not the webhook address', async () => {
  const core = await twilioOnly();
  const second = await twilioAccount(core, { from: '+4930222222' });
  const sms = await addAccount(core, 'twilio', { config: { messagingServiceSid: SERVICE } });
  await hook(core, sms, inbound({ Body: 'eins', To: 'whatsapp:+4930222222' }));
  await hook(core, core.twilio, inbound({ Body: 'zwei', To: 'whatsapp:+4930222222' }));
  const rows = await core.knex('mg_inbound').orderBy('id');
  const expected = (await core.accounts.getRow(second.id)).id;
  assert.deepEqual(
    rows.map((r) => [r.channel, r.account_id]),
    [
      ['whatsapp', expected],
      ['whatsapp', expected],
    ]
  );
  const windows = await core.knex('mg_wa_windows').pluck('account_id');
  assert.deepEqual(windows, [expected]);
});

test('inbound: WhatsApp on an SMS address without a WhatsApp account is ignored, as before', async () => {
  const core = await makeCore({ providers: fake.providers });
  const sms = await addAccount(core, 'twilio');
  assert.equal((await hook(core, sms, inbound({ Body: 'eins' }))).status, 200);
  assert.equal((await core.knex('mg_inbound')).length, 0);
});

test('inbound: files, places, hidden numbers and STOP', async () => {
  const core = await twilioOnly({ settings: { inboundMedia: { ...DEFAULTS.inboundMedia, storage: 'none' } } });
  const mm = `MM${'a'.repeat(32)}`;
  const MediaUrl0 = `https://api.twilio.com/2010-04-01/Accounts/${OWNER}/Messages/${mm}/Media/ME${'b'.repeat(32)}`;
  await hook(core, core.twilio, inbound({ NumMedia: '1', MediaUrl0, MediaContentType0: 'image/jpeg', Body: 'Schau' }));
  await hook(core, core.twilio, inbound({ Latitude: '52.5', Longitude: '13.4', Address: 'Berlin', Body: '' }));
  const bsuid = 'DE.13491208655302741918';
  await hook(
    core,
    core.twilio,
    inbound({ From: `whatsapp:${bsuid}`, ExternalUserId: bsuid, Username: 'ana.test', Body: 'Hi' })
  );
  const rows = await core.knex('mg_inbound').orderBy('id');
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['media', 'location', 'text']
  );
  const hidden = await core.contacts.getRowById(rows[2].contact_id);
  assert.equal(hidden.phone_sealed, null);
  const sent = await core.sender.send({ contactId: hidden.document_id, channel: 'whatsapp', text: 'Hallo Ana' });
  assert.equal(sent.channel, 'whatsapp');
  await drain(core);
  assert.equal(fake.of('twilio.send').at(-1).form.To, `whatsapp:${bsuid}`);

  await hook(core, core.twilio, inbound({ Body: 'STOP', OptOutType: 'STOP' }));
  assert.equal(await core.contacts.consentStatus(core.contact.id, 'whatsapp'), 'revoked');
});

test('failures: not on WhatsApp goes to the next channel, a marketing stop is remembered', async () => {
  const core = await twilioOnly();
  await addAccount(core, 'seven');
  await approved(core, { category: 'MARKETING' });
  await core.templates.create({
    key: 'order_shipped',
    channel: 'sms',
    language: 'de',
    name: 'SMS',
    content: { text: 'Hallo {{name}}, Bestellung {{order}} ist unterwegs.' },
  });
  const status = async (code) => {
    const row = await core.knex('mg_messages').where('channel', 'whatsapp').orderBy('id', 'desc').first();
    await hook(core, core.twilio, {
      MessageSid: row.provider_message_id,
      MessageStatus: 'undelivered',
      ErrorCode: code,
    });
    await drain(core);
  };
  await core.sender.send({ to: PHONE, template: 'order_shipped', variables: vars });
  await drain(core);
  await status('63024');
  assert.equal(fake.count('seven.send'), 1);
  assert.equal((await core.contacts.getRowById(core.contact.id)).wa_reachability, 'unreachable');

  await core.sender.send({ to: PHONE2, template: 'order_shipped', variables: vars });
  await drain(core);
  await status('63050');
  assert.equal(fake.count('seven.send'), 2);
  const second = await core.contacts.getRowByPhone(PHONE2);
  assert.ok(second.wa_marketing_stop_at);
});

test('failures: a full queue at Twilio is tried again, a number that cannot send is an account problem', async () => {
  const core = await twilioOnly();
  await hook(core, core.twilio, inbound({ Body: 'Hallo?' }));
  const text = () => core.sender.send({ to: PHONE, channel: 'whatsapp', text: 'Hallo' });
  fake.queue('twilio.send', { status: 429, json: { code: 63018 } });
  await text();
  await drain(core);
  assert.equal((await core.knex('mg_messages').first()).status, 'queued');
  core.tick(2 * MINUTE);
  await drain(core);
  assert.equal((await core.knex('mg_messages').first()).status, 'sent');
  fake.queue('twilio.send', { status: 400, json: { code: 63007 } });
  await text();
  await drain(core);
  const account = await dtoOf(core);
  assert.deepEqual([account.health.status === 'ok', account.health.code], [false, 'TWILIO_63007']);
});

test('upgrade: a database of 1.7 gets the new column and table and keeps its templates', async () => {
  const knex = sqliteKnex();
  const core = await makeCore({ knex, providers: fake.providers });
  const created = await template(core);
  await knex.schema.dropTable('mg_window_contents');
  await knex.schema.alterTable('mg_templates', (t) => t.dropColumn('approvals'));
  await knex('mg_meta').where('meta_key', 'schema_version').update({ meta_value: '5' });
  await ensureSchema(knex);
  assert.ok(await knex.schema.hasTable('mg_window_contents'));
  const dto = core.templates.toDto(await core.templates.getRow(created.id));
  assert.equal(dto.approvalStatus, 'DRAFT');
  assert.deepEqual(dto.approvals, []);
});

test('scenario: an installation with Meta only behaves as before', async () => {
  const core = await scenario(fake);
  await core.sender.send({ to: PHONE, template: 'order_shipped', language: 'de', variables: core.vars });
  await core.drain();
  assert.equal(fake.count('meta.send'), 1);
  const body = fake.of('meta.send')[0].json;
  assert.equal(body.type, 'template');
  assert.ok(!('twilio' in body) && !('meta' in body));
});
