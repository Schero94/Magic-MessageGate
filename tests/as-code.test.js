'use strict';

/**
 * Templates, accounts and settings described in code. The calls run at every
 * start of an app and in every process, so what matters most is what they do
 * not do: write, call a provider or lose an approval when nothing changed.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { startFakeProviders } = require('./helpers/fake-providers');
const { makeCore, sqliteKnex, addAccount, CREDS, PHONE } = require('./helpers/core');
const { fakeStrapi, makeCtx } = require('./helpers/strapi');
const { LOGIN, NUMBER, OTHER_LOGIN, twilioSteps } = require('./helpers/twilio-whatsapp');
const plugin = require('../server/src');

let fake;
test.before(async () => {
  fake = await startFakeProviders();
});
test.after(() => fake.close());
test.beforeEach(() => fake.reset());

const { twilioAccount, decide } = twilioSteps(() => fake);
const token = { auth: { strategy: { name: 'content-api-token' }, credentials: { id: 7 } } };

/** @param {object} [extra] */
const reminder = (extra = {}) => ({
  key: 'appointment_reminder',
  language: 'de',
  name: 'Terminerinnerung',
  channels: ['rcs', 'whatsapp', 'telegram', 'sms'],
  message: {
    text: 'Hallo {{name}}, passt {{time}}?',
    answers: {
      kind: 'buttons',
      options: [
        { title: 'Ja', payload: 'yes' },
        { title: 'Nein', payload: 'no' },
      ],
    },
  },
  variables: [
    { name: 'name', example: 'Ana' },
    { name: 'time', example: '14:30' },
  ],
  ...extra,
});

/** Two processes on one database. */
async function twoProcesses() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mg-code-')), 'db.sqlite');
  const options = () => ({ providers: fake.providers, knex: sqliteKnex(file) });
  return [await makeCore(options()), await makeCore(options())];
}

test('templates: created once, unchanged at the next start, changed only where they differ', async () => {
  const core = await makeCore({ providers: fake.providers });
  const first = await core.asCode.defineTemplate(reminder());
  assert.equal(first.change, 'created');
  assert.deepEqual(first.submissions, []);
  assert.deepEqual(Object.keys(first.template.templates), ['rcs', 'whatsapp', 'telegram', 'sms']);

  const again = await core.asCode.defineTemplate(reminder());
  assert.equal(again.change, 'unchanged');
  assert.equal(again.template.version, first.template.version);
  assert.equal(again.template.updatedAt, first.template.updatedAt);

  // What the code leaves out stays as an admin set it.
  await core.compositions.update(first.template.id, { isActive: false, version: first.template.version });
  const kept = await core.asCode.defineTemplate(reminder({ name: undefined }));
  assert.deepEqual([kept.change, kept.template.isActive], ['unchanged', false]);

  const changed = await core.asCode.defineTemplate(reminder({ name: 'Erinnerung', isActive: true }));
  assert.deepEqual([changed.change, changed.template.name, changed.template.isActive], ['updated', 'Erinnerung', true]);
  assert.equal((await core.compositions.list()).length, 1);

  // A deleted channel template is made again.
  await core.templates.remove(changed.template.templates.sms.id);
  const repaired = await core.asCode.defineTemplate(reminder({ name: 'Erinnerung' }));
  assert.equal(repaired.change, 'updated');
  assert.ok(repaired.template.templates.sms);
});

test('templates: "overwrite: false" keeps the text admins changed, mistakes are named', async () => {
  const core = await makeCore({ providers: fake.providers });
  const { template } = await core.asCode.defineTemplate(reminder());
  const message = { ...template.message, text: 'Vom Admin: {{name}}, {{time}}?' };
  await core.compositions.update(template.id, { message, version: template.version });
  const kept = await core.asCode.defineTemplate(reminder({ overwrite: false }));
  assert.deepEqual([kept.change, kept.template.message.text], ['unchanged', message.text]);
  const replaced = await core.asCode.defineTemplate(reminder());
  assert.deepEqual([replaced.change, replaced.template.message.text], ['updated', reminder().message.text]);

  const invalid = (extra, field) =>
    assert.rejects(core.asCode.defineTemplate(reminder(extra)), (error) => {
      assert.ok(['CONFIG_INVALID', 'INVALID_REQUEST'].includes(error.code), error.message);
      assert.match(String(error.details.field), field);
      return true;
    });
  await invalid({ message: { text: '' } }, /message/);
  await invalid({ chanels: ['sms'] }, /^$/);
  await invalid({ submit: 'yes' }, /submit/);
  await assert.rejects(core.asCode.defineTemplate(reminder({ key: undefined })), { code: 'CONFIG_INVALID' });
  await assert.rejects(core.asCode.defineTemplate(null), { code: 'CONFIG_INVALID' });
});

test('templates: handed in once per provider; a refusal is reported, not thrown', async () => {
  const core = await makeCore({ providers: fake.providers });
  const meta = await addAccount(core, 'meta');
  const twilio = await twilioAccount(core);
  await twilioAccount(core, { from: '+4930222222' });
  const rcs = await core.accounts.create({
    channel: 'rcs',
    provider: 'twilio',
    name: 'RCS',
    config: { ...LOGIN, messagingServiceSid: `MG${'c'.repeat(32)}` },
  });
  fake.queue('meta.submit', { status: 400, json: { error: { code: 100, message: 'x' } } });
  const first = await core.asCode.defineTemplate(reminder({ submit: true }));
  assert.deepEqual(
    first.submissions.map((s) => [s.channel, s.accountId, s.ok, s.code]),
    [
      ['rcs', rcs.id, true, null],
      ['whatsapp', meta.id, false, 'PROVIDER_ERROR'],
      ['whatsapp', twilio.id, true, null],
    ],
    'two numbers of one Twilio account share the approval'
  );
  assert.match(first.submissions[1].reason, /^META_/);
  assert.equal(first.template.templates.rcs.approvalStatus, 'APPROVED');

  // The next start only repeats what is missing.
  const second = await core.asCode.defineTemplate(reminder({ submit: true }));
  assert.equal(second.change, 'unchanged');
  assert.deepEqual(
    second.submissions.map((s) => [s.accountId, s.ok]),
    [[meta.id, true]]
  );
  const counts = () => [fake.count('meta.submit'), fake.count('twilio.review'), fake.count('twilio.content')];
  const before = counts();
  assert.deepEqual((await core.asCode.defineTemplate(reminder({ submit: true }))).submissions, []);
  assert.deepEqual(counts(), before);

  // A rejection needs a new text or a person; a new text is handed in again.
  decide('rejected', 'INVALID_FORMAT');
  await core.syncTemplates(twilio.id);
  assert.deepEqual((await core.asCode.defineTemplate(reminder({ submit: true }))).submissions, []);
  const text = 'Guten Tag {{name}}, passt {{time}}?';
  const message = { ...reminder().message, text };
  const changed = await core.asCode.defineTemplate(reminder({ message, submit: [twilio.id] }));
  assert.deepEqual(
    changed.submissions.map((s) => s.accountId),
    [twilio.id],
    'only the named account'
  );

  // By hand, also again after a rejection.
  decide('rejected', 'INVALID_FORMAT');
  await core.syncTemplates(twilio.id);
  const id = changed.template.templates.whatsapp.id;
  const again = await core.asCode.submit(id, twilio.id);
  assert.equal(again.submissions[0].ok, true);
  assert.equal(again.template.approvals.find((a) => a.provider === 'twilio').status, 'PENDING');
  await assert.rejects(core.asCode.submit('nothere'), { code: 'NOT_FOUND' });
});

test('templates and accounts: two processes start at once and do the work only once', async () => {
  const [a, b] = await twoProcesses();
  const account = {
    channel: 'whatsapp',
    provider: 'twilio',
    name: 'WhatsApp',
    config: { ...LOGIN, from: NUMBER },
  };
  fake.twilioSenders.push({
    sid: `XE${'1'.repeat(32)}`,
    sender_id: `whatsapp:${NUMBER}`,
    status: 'ONLINE',
    webhook: {},
  });
  const accounts = await Promise.all([a, b].map((core) => core.asCode.defineAccount(account)));
  assert.deepEqual(accounts.map((r) => r.change).sort(), ['created', 'unchanged']);
  assert.equal(accounts[0].account.id, accounts[1].account.id);
  assert.equal(fake.count('twilio.account'), 1, 'tested by the process that created it');

  const templates = await Promise.all([a, b].map((core) => core.asCode.defineTemplate(reminder({ submit: true }))));
  assert.deepEqual(templates.map((r) => r.change).sort(), ['created', 'unchanged']);
  assert.equal(fake.count('twilio.review'), 1);
  assert.equal((await a.knex('mg_claims').where('claim_key', 'like', 'define:%')).length, 0);
});

test('templates: a save that is interrupted leaves nothing behind', async () => {
  const core = await makeCore({ providers: fake.providers });
  const failOn = (method, nth) => {
    const real = core.templates[method];
    let calls = 0;
    core.templates[method] = (...args) => {
      calls += 1;
      if (calls === nth) throw new Error('connection terminated');
      return real(...args);
    };
    return () => {
      core.templates[method] = real;
    };
  };
  const texts = async () => (await core.templates.list()).map((t) => t.content.body || t.content.text);

  let restore = failOn('create', 3);
  await assert.rejects(core.asCode.defineTemplate(reminder({ overwrite: false })), /terminated/);
  restore();
  assert.deepEqual([await texts(), await core.compositions.list()], [[], []]);
  const created = await core.asCode.defineTemplate(reminder({ overwrite: false }));
  assert.equal(created.change, 'created');
  assert.equal(Object.values(created.template.templates).filter(Boolean).length, 4);

  const next = reminder({ message: { text: 'Neu: {{name}}, {{time}}' } });
  restore = failOn('update', 3);
  await assert.rejects(core.asCode.defineTemplate(next), /terminated/);
  restore();
  assert.ok((await texts()).every((text) => text.startsWith('Hallo')));
  assert.equal((await core.asCode.defineTemplate(next)).change, 'updated');
  assert.ok((await texts()).every((text) => text.startsWith('Neu')));
});

test('templates: an admin who saves at the same moment does not stop the start', async () => {
  const core = await makeCore({ providers: fake.providers });
  const { template } = await core.asCode.defineTemplate(reminder());
  const update = core.compositions.update;
  core.compositions.update = async (...args) => {
    core.compositions.update = update;
    await update(template.id, { name: 'By an admin' });
    return update(...args);
  };
  const result = await core.asCode.defineTemplate(reminder({ category: 'MARKETING' }));
  assert.deepEqual(
    [result.change, result.template.category, result.template.name],
    ['updated', 'MARKETING', 'Terminerinnerung']
  );
});

test('templates: a channel that was switched off stays off until the message is switched on again', async () => {
  const core = await makeCore({ providers: fake.providers });
  const { template } = await core.asCode.defineTemplate(reminder());
  await core.templates.update(template.templates.sms.id, { isActive: false });
  const active = async (extra) => {
    const { template: now } = await core.asCode.defineTemplate(reminder(extra));
    return Object.values(now.templates).map((t) => t.isActive);
  };
  assert.deepEqual(await active({ name: 'Other name' }), [true, true, true, false]);
  assert.deepEqual(await active({ isActive: false }), [false, false, false, false]);
  assert.deepEqual(await active({ isActive: true }), [true, true, true, true]);
});

test('templates: a list of accounts or channels with a typo is refused', async () => {
  const core = await makeCore({ providers: fake.providers });
  await assert.rejects(core.asCode.defineTemplate(reminder({ submit: ['doesnotexist'] })), {
    code: 'INVALID_REQUEST',
    details: { field: 'submit' },
  });
  await assert.rejects(core.asCode.defineTemplate(reminder({ replace: ['smss'] })), {
    code: 'CONFIG_INVALID',
    details: { field: 'replace' },
  });
  assert.equal((await core.compositions.list()).length, 0);
});

test('templates: handing in an approved template again changes nothing', async () => {
  const core = await makeCore({ providers: fake.providers });
  const account = await twilioAccount(core);
  const { template } = await core.asCode.defineTemplate(reminder({ submit: true }));
  const { id } = template.templates.whatsapp;
  assert.deepEqual((await core.asCode.submit(id, account.id)).submissions, [], 'still in review');
  decide('approved');
  await core.syncTemplates(account.id);
  const again = await core.asCode.submit(id, account.id);
  assert.deepEqual(
    [again.submissions, again.template.approvalStatus, fake.count('twilio.review')],
    [[], 'APPROVED', 1]
  );
});

test('a process that died during its start holds up the next one only until its lease ends', async () => {
  const core = await makeCore({ providers: fake.providers });
  await core.knex('mg_claims').insert({
    claim_key: 'define:template:appointment_reminder:de',
    holder: 'dead',
    expires_at: core.ctx.now() + 400,
  });
  const result = await core.asCode.defineTemplate(reminder());
  assert.equal(result.change, 'created');
  assert.equal((await core.knex('mg_claims').where('claim_key', 'like', 'define:%')).length, 0);
});

test('accounts: found by name, tested when new or changed, secrets are never returned', async () => {
  const core = await makeCore({ providers: fake.providers });
  const bot = { channel: 'telegram', provider: 'telegram', name: 'Bot', config: CREDS.telegram };
  const created = await core.asCode.defineAccount(bot);
  assert.deepEqual([created.change, created.test.ok, created.account.health.status], ['created', true, 'ok']);
  assert.ok(!JSON.stringify(created).includes(CREDS.telegram.botToken));
  assert.equal(fake.count('telegram.setWebhook'), 1, 'the webhook is registered');

  const same = await core.asCode.defineAccount(bot);
  assert.deepEqual([same.change, same.test], ['unchanged', null]);
  assert.equal(fake.count('telegram.setWebhook'), 1);

  // An admin's choice stays unless the code names it, and a missing variable never deletes a secret.
  await core.accounts.update(created.account.id, { isActive: false, priority: 7 });
  const config = { botToken: undefined };
  const kept = await core.asCode.defineAccount({ ...bot, config, isDefault: undefined });
  assert.deepEqual([kept.change, kept.account.isActive, kept.account.priority], ['unchanged', false, 7]);

  const rotated = await core.asCode.defineAccount({
    ...bot,
    isActive: true,
    config: { botToken: '987654321:AAsyntheticTokenValue_0987654321xyz' },
  });
  assert.deepEqual([rotated.change, rotated.account.id], ['updated', created.account.id]);
  assert.equal(fake.count('telegram.setWebhook'), 2, 'the new bot gets the webhook');
  assert.equal((await core.accounts.list()).length, 1);

  // A failing connection is reported and tried again at the next start.
  fake.queue('telegram.getMe', { status: 401, json: { ok: false, error_code: 401, description: 'Unauthorized' } });
  const failed = await core.asCode.defineAccount({ ...bot, name: 'Second bot' });
  assert.deepEqual([failed.change, failed.test.ok, failed.account.health.status], ['created', false, 'error']);
  const later = await core.asCode.defineAccount({ ...bot, name: 'Second bot' });
  assert.deepEqual([later.change, later.test.ok], ['unchanged', true]);
  assert.equal((await core.asCode.defineAccount({ ...bot, name: 'Third bot', test: false })).test, null);

  // Limits from unset variables and another spelling of the bot's name are no change.
  const limited = { ...bot, name: 'Third bot', limits: { perSecond: undefined, perDay: 100 }, test: false };
  await core.asCode.defineAccount(limited);
  const spelled = { ...CREDS.telegram, botUsername: 'Synthetic_Test_Bot' };
  assert.equal((await core.asCode.defineAccount(limited)).change, 'unchanged');
  await core.asCode.defineAccount({ ...bot, name: 'Second bot', config: spelled });
  assert.equal((await core.asCode.defineAccount({ ...bot, name: 'Second bot', config: spelled })).change, 'unchanged');

  await assert.rejects(core.asCode.defineAccount({ ...bot, name: 'X', config: {} }), { code: 'CONFIG_INVALID' });
  await assert.rejects(core.asCode.defineAccount({ ...bot, tokn: 1 }), { code: 'CONFIG_INVALID' });
  await assert.rejects(core.asCode.defineAccount(), { code: 'CONFIG_INVALID' });
});

test('accounts: a webhook that is missing is registered at a later start', async () => {
  const bot = { channel: 'telegram', provider: 'telegram', name: 'Bot', config: CREDS.telegram };
  const hooks = () => fake.count('telegram.setWebhook');

  // Telegram refuses it once.
  const core = await makeCore({ providers: fake.providers });
  const logs = [];
  core.ctx.log.warn = (message) => logs.push(message);
  fake.queue('telegram.setWebhook', { status: 429, json: { ok: false, error_code: 429, description: 'Too Many' } });
  assert.equal((await core.asCode.defineAccount(bot)).test.info.webhook, 'failed');
  assert.match(logs.join(), /webhook of an account \(telegram\) was not registered/);
  assert.equal((await core.asCode.defineAccount(bot)).test.info.webhook, 'registered');
  assert.equal((await core.asCode.defineAccount(bot)).test, null);
  assert.equal(hooks(), 2);

  // The process ends after it stored a new token and before the test.
  const next = { ...bot, config: { botToken: '987654321:AAsyntheticTokenValue_0987654321xyz' } };
  const { testConnection } = core.accounts;
  core.accounts.testConnection = async () => {
    throw new Error('process ended');
  };
  await assert.rejects(core.asCode.defineAccount(next), /process ended/);
  core.accounts.testConnection = testConnection;
  const [account] = await core.accounts.list();
  assert.deepEqual([account.health.status, account.receivesPolls], ['unknown', false]);
  assert.equal((await core.asCode.defineAccount(next)).test.info.webhook, 'registered');

  // The public address is only set after the first start.
  fake.reset();
  const knex = sqliteKnex();
  const early = await makeCore({ knex, providers: fake.providers, config: { publicUrl: undefined } });
  await early.asCode.defineAccount(bot);
  assert.equal(hooks(), 0);
  const later = await makeCore({ knex, providers: fake.providers });
  await later.asCode.defineAccount(bot);
  assert.equal((await later.asCode.defineAccount(bot)).test, null);
  assert.equal(hooks(), 1);
});

test('accounts: seven.io and WhatsApp at Twilio get a missing webhook too, removed hooks stay removed', async () => {
  const core = await makeCore({ providers: fake.providers });
  const seven = { channel: 'sms', provider: 'seven', name: 'SMS', config: CREDS.seven };
  const { account } = await core.asCode.defineAccount(seven);
  assert.equal((await core.asCode.defineAccount(seven)).test, null);
  await core.accounts.removeWebhook(account.id);
  assert.equal((await core.asCode.defineAccount(seven)).test, null, 'an admin removed them on purpose');

  fake.twilioSenders.push({
    sid: `XE${'1'.repeat(32)}`,
    sender_id: `whatsapp:${NUMBER}`,
    status: 'ONLINE',
    webhook: {},
  });
  fake.queue('twilio.senderUpdate', { status: 500, json: {} });
  const whatsapp = { channel: 'whatsapp', provider: 'twilio', name: 'WA', config: { ...LOGIN, from: NUMBER } };
  assert.equal((await core.asCode.defineAccount(whatsapp)).test.info.sender.webhook, 'none');
  assert.equal((await core.asCode.defineAccount(whatsapp)).test.info.sender.webhook, 'ours');
  assert.equal((await core.asCode.defineAccount(whatsapp)).test, null);
});

test('accounts: a change leaves all other fields alone', async () => {
  const core = await makeCore({ providers: fake.providers });
  const { id } = await core.accounts.create({
    channel: 'telegram',
    provider: 'telegram',
    name: 'Bot',
    config: CREDS.telegram,
    limits: { perSecond: 20 },
  });
  await core.accounts.update(id, { isActive: false, isDefault: true, priority: 7 });
  const renamed = await core.accounts.update(id, { name: 'Other' });
  assert.deepEqual(
    [renamed.isActive, renamed.isDefault, renamed.priority, renamed.limits],
    [false, true, 7, { perSecond: 20 }]
  );
});

test('accounts: code can switch the sender, remove an optional value and is told about two defaults', async () => {
  const core = await makeCore({ providers: fake.providers });
  const logs = [];
  core.ctx.log.warn = (message) => logs.push(message);
  const service = `MG${'c'.repeat(32)}`;
  const sms = (config, extra) => ({
    channel: 'sms',
    provider: 'twilio',
    name: 'SMS',
    config: { ...LOGIN, ...config },
    test: false,
    ...extra,
  });
  const key = { apiKeySid: `SK${'1'.repeat(32)}`, apiKeySecret: 'synthetic-secret' };
  await core.asCode.defineAccount(sms({ messagingServiceSid: service, ...key }));
  let { account } = await core.asCode.defineAccount(sms({ from: NUMBER, apiKeySid: null, apiKeySecret: null }));
  assert.deepEqual(account.config, { accountSid: LOGIN.accountSid, from: NUMBER });
  assert.equal(account.secretsSet.apiKeySecret, undefined);
  ({ account } = await core.asCode.defineAccount(sms({ messagingServiceSid: service })));
  assert.deepEqual([account.config.from, account.config.messagingServiceSid], [undefined, service]);
  ({ account } = await core.asCode.defineAccount(sms({ from: NUMBER, messagingServiceSid: service })));
  assert.deepEqual([account.config.from, account.config.messagingServiceSid], [NUMBER, service]);
  await assert.rejects(core.asCode.defineAccount(sms({ authToken: null })), { code: 'CONFIG_INVALID' });

  assert.deepEqual(logs, []);
  for (const name of ['SMS', 'Other'])
    await core.asCode.defineAccount(sms({ from: NUMBER }, { name, isDefault: true }));
  assert.match(logs.join(), /two sms accounts the default/);
});

test('accounts: a login shared between channels follows the first account', async () => {
  const core = await makeCore({ providers: fake.providers });
  const sms = { channel: 'sms', provider: 'twilio', name: 'SMS', config: CREDS.twilio, test: false };
  const { account } = await core.asCode.defineAccount(sms);
  const whatsapp = {
    channel: 'whatsapp',
    provider: 'twilio',
    name: 'WhatsApp',
    loginFrom: account.id,
    config: { from: NUMBER },
    test: false,
  };
  assert.equal((await core.asCode.defineAccount(whatsapp)).change, 'created');
  assert.equal((await core.asCode.defineAccount(whatsapp)).change, 'unchanged');
  await core.asCode.defineAccount({ ...sms, config: { ...CREDS.twilio, ...OTHER_LOGIN } });
  const moved = await core.asCode.defineAccount(whatsapp);
  assert.deepEqual([moved.change, moved.account.config.accountSid], ['updated', OTHER_LOGIN.accountSid]);
});

test('settings: only the named ones change, with the checks of the admin', async () => {
  const core = await makeCore({ providers: fake.providers });
  const before = await core.settings.get();
  await core.asCode.updateSettings({ defaultCountry: 'DE', routing: { nextChannelAfterMinutes: 0 } });
  assert.equal((await core.settings.getWithRevision()).revision, 0, 'nothing to save');

  const saved = await core.asCode.updateSettings({ routing: { defaultChain: ['whatsapp', 'sms'] } });
  assert.deepEqual(saved.routing, { ...before.routing, defaultChain: ['whatsapp', 'sms'] });
  assert.deepEqual({ ...saved, routing: null }, { ...before, routing: null });
  assert.equal((await core.settings.getWithRevision()).revision, 1);

  await assert.rejects(core.asCode.updateSettings({ routing: { defaultChain: ['sms', 'whatsapp'] } }), {
    code: 'CONFIG_INVALID',
  });
  await assert.rejects(core.asCode.updateSettings({ outgoingWebhook: { url: 'https://127.0.0.1/x' } }), {
    code: 'WEBHOOK_URL_INVALID',
  });
  await assert.rejects(core.asCode.updateSettings({ unknown: 1 }), { code: 'CONFIG_INVALID' });
  await assert.rejects(core.asCode.updateSettings([]), { code: 'INVALID_REQUEST' });

  // Two processes with different changes: none gets lost.
  const [a, b] = await twoProcesses();
  await Promise.all([
    a.asCode.updateSettings({ defaultCountry: 'AT' }),
    b.asCode.updateSettings({ retention: { messageDays: 30 } }),
  ]);
  const { value } = await a.settings.getWithRevision();
  assert.deepEqual([value.defaultCountry, value.retention.messageDays], ['AT', 30]);
});

test('settings: unchanged in every spelling, and one unknown value costs none of the others', async () => {
  const core = await makeCore({ providers: fake.providers });
  const patch = {
    defaultCountry: 'AT',
    optOutKeywords: ['STOP', ' ENDE'],
    routing: { rules: [{ id: 'at', name: 'AT', countries: ['AT'], chain: ['whatsapp', 'sms'] }] },
    retention: { messageDays: 3650 },
  };
  for (let i = 0; i < 3; i += 1) await core.asCode.updateSettings(patch);
  assert.equal((await core.settings.getWithRevision()).revision, 1);

  // Written by a newer version, then this one is installed again.
  const row = await core.knex('mg_meta').where('meta_key', 'settings').first();
  const stored = JSON.parse(row.meta_value);
  const newer = {
    ...stored,
    newGroup: { a: 1 },
    lookup: { ...stored.lookup, cacheDays: 9999, monthlyBudget: 7, newField: true },
  };
  await core
    .knex('mg_meta')
    .where('meta_key', 'settings')
    .update({ meta_value: JSON.stringify(newer) });
  const saved = await core.asCode.updateSettings({ requireConsent: false });
  assert.deepEqual(
    [saved.defaultCountry, saved.requireConsent, saved.retention.messageDays, saved.routing.rules.length],
    ['AT', false, 3650, 1]
  );
  assert.deepEqual([saved.lookup.monthlyBudget, saved.lookup.cacheDays], [7, 30]);

  await assert.rejects(core.asCode.updateSettings({ routing: { chain: [] } }), {
    details: { field: 'routing.chain', path: 'routing.chain' },
  });
});

test('services: everything the admin can do is there for code', async () => {
  const strapi = await fakeStrapi({ providers: { ...fake.providers, mode: 'sandbox' } });
  const service = (name) => plugin.services[name]({ strapi });
  const { account } = await service('accounts').define({
    channel: 'sms',
    provider: 'seven',
    name: 'SMS',
    config: CREDS.seven,
  });
  assert.equal((await service('accounts').list()).length, 1);
  assert.equal((await service('accounts').get(account.id)).secretsSet.apiKey, true);
  assert.equal((await service('accounts').update(account.id, { priority: 5 })).priority, 5);
  assert.equal((await service('accounts').test(account.id)).ok, true);

  const { template } = await service('templates').define(reminder({ channels: ['sms', 'whatsapp'] }));
  assert.equal((await service('compositions').list())[0].id, template.id);
  assert.equal((await service('compositions').get(template.id)).key, 'appointment_reminder');
  const [sms] = await service('templates').list({ channel: 'sms' });
  assert.equal((await service('templates').get(sms.id)).key, 'appointment_reminder');
  const own = await service('templates').create({
    key: 'note',
    channel: 'sms',
    language: 'de',
    name: 'Notiz',
    content: { text: 'Hallo {{name}}' },
  });
  assert.equal((await service('templates').update(own.id, { name: 'Kurznotiz' })).name, 'Kurznotiz');
  await service('templates').remove(own.id);
  await assert.rejects(service('templates').get(own.id), { code: 'NOT_FOUND' });

  const contact = await service('contacts').upsert(PHONE);
  await service('contacts').grantConsent(contact.id, 'sms');
  await strapi.core.contacts.suppress((await strapi.core.contacts.getRow(contact.id)).id, 'sms', 'invalid');
  assert.equal((await service('contacts').get(contact.id)).suppressions.length, 1);
  assert.equal((await service('contacts').unblock(contact.id, 'sms')).suppressions.length, 0);
  assert.equal((await service('contacts').list({ phone: PHONE })).results[0].id, contact.id);

  const sent = await service('messages').send({
    to: PHONE,
    channel: 'sms',
    template: 'appointment_reminder',
    variables: { name: 'Ana', time: '14:30' },
  });
  await service('sandbox').drain();
  await service('sandbox').simulateInbound({ to: PHONE, channel: 'sms', text: '1' });
  assert.equal((await service('conversations').list({ open: true })).results.length, 1);
  assert.equal((await service('conversations').markProcessed(contact.id)).processed, 1);
  assert.equal((await service('messages').get(sent.id)).replies.items[0].buttonPayload, 'yes');
  assert.equal((await service('analytics').summary()).totals.sent, 1);
  assert.ok('used' in (await service('lookup').budget()));
  assert.equal((await service('settings').update({ defaultCountry: 'AT' })).defaultCountry, 'AT');
  assert.equal((await service('settings').get()).defaultCountry, 'AT');

  assert.ok(JSON.stringify(await service('contacts').export(contact.id)).includes(PHONE));
  await service('contacts').erase(contact.id);
  for (const call of [
    () => service('contacts').get(contact.id),
    () => service('contacts').export(contact.id),
    () => service('contacts').erase(contact.id),
    () => service('contacts').grantConsent(contact.id, 'sms'),
    () => service('conversations').markProcessed(contact.id),
    () => service('accounts').get('nothere'),
  ])
    await assert.rejects(call, { code: 'NOT_FOUND' });
  await service('compositions').remove(template.id);
  await service('accounts').remove(account.id);
  assert.deepEqual(await service('accounts').list(), []);
});

test('Content API: templates are described, listed and handed in with an API token', async () => {
  const strapi = await fakeStrapi({ providers: fake.providers, rateLimits: { templatesPerMinute: 9 } });
  await addAccount(strapi.core, 'meta');
  const api = plugin.controllers['template-api']({ strapi });
  const call = async (handler, input) => {
    const ctx = makeCtx({ state: token, ...input });
    await api[handler](ctx);
    return ctx;
  };
  const { key, language, ...body } = reminder({ channels: ['whatsapp', 'sms'] });
  const params = { key, language };
  assert.equal((await call('define', { method: 'PUT', params, body, state: {} })).status, 403);

  let ctx = await call('define', { method: 'PUT', params, body: { data: body } });
  assert.deepEqual([ctx.status, ctx.body.data.change], [201, 'created']);
  ctx = await call('define', { method: 'PUT', params, body });
  assert.deepEqual([ctx.status, ctx.body.data.change], [200, 'unchanged']);
  ctx = await call('define', { method: 'PUT', params: { ...params, key: 'Not valid' }, body });
  assert.deepEqual([ctx.status, ctx.body.error.details.code], [400, 'CONFIG_INVALID']);

  // Handing in is a permission of its own.
  const strategy = {
    name: 'content-api-token',
    verify: (_auth, { scope }) => {
      if (scope.some((name) => name.endsWith('template-api.submit'))) throw new Error('Forbidden');
    },
  };
  const state = { auth: { strategy, credentials: { id: 7 } } };
  ctx = await call('define', { method: 'PUT', params, body: { ...body, submit: true }, state });
  assert.deepEqual([ctx.status, ctx.body.error.details.field, fake.count('meta.submit')], [403, 'submit', 0]);

  ctx = await call('list', { query: { channel: 'whatsapp' } });
  const [{ id }] = ctx.body.data;
  ctx = await call('submit', { method: 'POST', params: { id }, body: {} });
  assert.deepEqual([ctx.body.data.submissions[0].ok, ctx.body.data.template.approvalStatus], [true, 'PENDING']);
  assert.equal((await call('get', { params: { id } })).body.data.key, key);
  assert.equal((await call('get', { params: { id: 'nothere' } })).status, 404);
  assert.equal((await call('list', { query: { chanel: 'sms' } })).status, 400);
  ctx = await call('list', {});
  assert.deepEqual([ctx.status, ctx.headers['Retry-After']], [429, '60']);
});
