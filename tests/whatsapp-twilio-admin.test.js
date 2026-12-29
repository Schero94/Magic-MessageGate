'use strict';

/**
 * Admin logic for WhatsApp through Twilio: which fields are asked for, whose
 * login is taken over, and which copies of a template are shown; and the
 * answer to a request the provider refused.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { MessageGateError } = require('../server/src/utils/errors');
const { handle } = require('../server/src/controllers/respond');

const load = (rel) => import(path.join(__dirname, '..', 'admin', 'src', rel));
const SID = `AC${'a'.repeat(32)}`;
const OTHER = `AC${'b'.repeat(32)}`;
const echo = (id) => id;

test('connect: WhatsApp through Twilio asks for a number or a service, never for a name', async () => {
  const pr = await load('utils/providers.mjs');
  const login = { accountSid: SID, authToken: 'b'.repeat(32) };
  const check = (values, options) => pr.validateCredentials('twilio', values, {}, 'whatsapp', options);
  assert.deepEqual(check({ ...login }), { from: 'required' });
  assert.deepEqual(check({ ...login, from: 'Shop' }), { from: 'invalid' });
  assert.deepEqual(check({ ...login, from: '+4930111111' }), {});
  assert.deepEqual(check({ ...login, messagingServiceSid: `MG${'c'.repeat(32)}` }), {});

  // Taken over: only the sender is asked for and sent.
  assert.deepEqual(check({ from: '+4930111111' }, { reuseLogin: true }), {});
  assert.deepEqual(check({}, { reuseLogin: true }), { from: 'required' });
  assert.deepEqual(
    pr.credentialPayload('twilio', { ...login, from: ' +4930111111 ' }, 'whatsapp', { reuseLogin: true }),
    { from: '+4930111111' }
  );
  assert.deepEqual(
    pr.withoutLogin(pr.fieldsFor('twilio', 'whatsapp')).map((f) => f.name),
    ['from', 'messagingServiceSid']
  );
});

test('connect: every Twilio login is offered once', async () => {
  const { twilioLogins } = await load('utils/providers.mjs');
  const accounts = [
    { id: 'm', provider: 'meta', config: { phoneNumberId: '1' } },
    { id: 'sms', provider: 'twilio', config: { accountSid: SID } },
    { id: 'rcs', provider: 'twilio', config: { accountSid: SID } },
    { id: 'second', provider: 'twilio', config: { accountSid: OTHER } },
    { id: 'broken', provider: 'twilio', config: {} },
  ];
  assert.deepEqual(
    twilioLogins(accounts).map((a) => a.id),
    ['sms', 'second']
  );
  assert.deepEqual(twilioLogins([]), []);
});

test('connect: the notice about replies names the place in the Twilio Console, or nothing', async () => {
  const { webhookHint, whatsappSenderNotice } = await load('utils/providers.mjs');
  assert.equal(webhookHint(echo, 'twilio', 'whatsapp'), 'accounts.webhookUrl.twilioWhatsapp');
  assert.equal(webhookHint(echo, 'twilio', 'sms'), 'accounts.webhookUrl.twilio');
  const text = (webhook) => whatsappSenderNotice(echo, { webhook })?.text;
  assert.equal(text('set'), undefined);
  assert.equal(whatsappSenderNotice(echo, null), null, 'other channels');
  assert.equal(text('other'), 'accounts.twilio.replies.other.body');
  assert.equal(text('service'), 'accounts.twilio.replies.service');
  assert.equal(text('console'), 'accounts.twilio.replies.sandbox');
  assert.equal(text('none'), 'accounts.twilio.replies.number');
});

test('templates: one copy per provider, and only those that can be handed in are open', async () => {
  const { submitAccounts, whatsappCopies } = await load('utils/templates.mjs');
  const meta = { id: 'm', name: 'Support', channel: 'whatsapp', provider: 'meta', config: {} };
  const twilio = { id: 't', name: 'Shop', channel: 'whatsapp', provider: 'twilio', config: { accountSid: SID } };
  const second = { id: 's', name: 'Service', channel: 'whatsapp', provider: 'twilio', config: { accountSid: OTHER } };
  const sms = { id: 'x', name: 'SMS', channel: 'sms', provider: 'twilio', config: { accountSid: SID } };
  const short = (template, accounts) =>
    whatsappCopies(template, accounts).map((c) => [c.name, c.status, c.open, c.accountId]);

  assert.deepEqual(short({ approvals: [] }, [meta, sms]), [['Meta', 'DRAFT', true, 'm']], 'SMS is no WhatsApp account');
  assert.deepEqual(
    short(
      {
        approvals: [
          { provider: 'meta', status: 'APPROVED', reason: null },
          { provider: 'twilio', owner: SID, status: 'REJECTED', reason: 'INVALID' },
        ],
      },
      [twilio, meta]
    ),
    [
      ['Twilio', 'REJECTED', true, 't'],
      ['Meta', 'APPROVED', false, 'm'],
    ]
  );
  // Two Twilio accounts are told apart by their names, two numbers of one account are one copy.
  assert.deepEqual(
    short({ approvals: [{ provider: 'twilio', owner: OTHER, status: 'PENDING', reason: null }] }, [
      twilio,
      { ...twilio, id: 't2', name: 'Shop 2' },
      second,
    ]),
    [
      ['Shop', 'DRAFT', true, 't'],
      ['Service', 'PENDING', false, 's'],
    ]
  );
  // The account was removed, or this role may not see accounts: the state stays, nothing can be handed in.
  assert.deepEqual(short({ approvals: [{ provider: 'meta', status: 'REJECTED', reason: 'X' }] }, []), [
    ['Meta', 'REJECTED', false, null],
  ]);
  assert.deepEqual(short({}, []), [], 'answers of an older server');

  // Two Meta accounts can belong to different businesses: both stay selectable, what is still missing comes first.
  const accounts = [{ ...meta, id: 'm1', name: 'Berlin' }, { ...meta, id: 'm2', name: 'Hamburg' }, twilio, sms];
  const choice = (approvals) =>
    submitAccounts(whatsappCopies({ approvals }, accounts), accounts).map((a) => [a.id, a.name, a.open]);
  assert.deepEqual(choice([]), [
    ['m1', 'Berlin', true],
    ['m2', 'Hamburg', true],
    ['t', 'Shop', true],
  ]);
  assert.deepEqual(choice([{ provider: 'meta', status: 'APPROVED', reason: null }]), [
    ['t', 'Shop', true],
    ['m1', 'Berlin', false],
    ['m2', 'Hamburg', false],
  ]);
});

test('accounts: a login typed before "Same as …" was chosen is dropped, the rest of the form stays', async () => {
  const { withoutLoginValues } = await load('utils/providers.mjs');
  const typed = { accountSid: OTHER, authToken: 'x', apiKeySid: 'y', from: '+4930111111' };
  assert.deepEqual(withoutLoginValues(typed), { from: '+4930111111' });
});

test('errors: the reason of a refused request never replaces the error code', async () => {
  const ctx = {};
  await handle(ctx, async () => {
    throw new MessageGateError('PROVIDER_ERROR', undefined, { reason: 'TWILIO_20003', code: 'sneaky' });
  });
  assert.equal(ctx.status, 502);
  assert.deepEqual(ctx.body.error.details, { reason: 'TWILIO_20003', code: 'PROVIDER_ERROR' });
});
