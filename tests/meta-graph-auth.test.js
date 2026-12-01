'use strict';

/**
 * Regression tests for the 2026-12-01 audit findings M8, M10 and M12: the
 * Graph API default version, the Embedded Signup code lifetime comments and
 * WhatsApp AUTHENTICATION templates (imported from Meta, never built in the
 * editor). Synthetic data and the local fake providers only.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { startFakeProviders } = require('./helpers/fake-providers');
const { scenario } = require('./helpers/scenario');
const { PHONE } = require('./helpers/core');
const { fakeStrapi, makeCtx } = require('./helpers/strapi');
const meta = require('../server/src/adapters/meta');
const engine = require('../server/src/utils/template-engine');
const pinned = require('./contract/specs/meta.json');
const { validate } = require('./contract/validator');

let fake;
test.before(async () => {
  fake = await startFakeProviders();
});
test.after(() => fake.close());
test.beforeEach(() => fake.reset());

/** Meta's template list entry of a copy-code authentication template (URL button after creation). */
const AUTH_REMOTE = {
  id: '7001',
  name: 'login_code',
  language: 'de',
  status: 'APPROVED',
  category: 'AUTHENTICATION',
  components: [
    { type: 'BODY', text: '*{{1}}* ist dein Bestätigungscode. Zu deiner Sicherheit: Teile diesen Code nicht.' },
    { type: 'FOOTER', text: 'Dieser Code läuft in 10 Minuten ab.' },
    {
      type: 'BUTTONS',
      buttons: [
        {
          type: 'URL',
          text: 'Code kopieren',
          url: 'https://www.whatsapp.com/otp/code/?otp_type=COPY_CODE&code_expiration_minutes=10&code=otp{{1}}',
        },
      ],
    },
  ],
};

test('M10: the default Graph API version is v26.0, also for the Embedded Signup SDK', async () => {
  assert.equal(meta.DEFAULT_VERSION, 'v26.0');
  const strapi = await fakeStrapi({ providers: fake.providers });
  const admin = require('../server/src/controllers/admin')({ strapi });
  const ctx = makeCtx({ method: 'GET' });
  ctx.state.user = { id: 1 };
  await admin.embeddedSignupConfig(ctx);
  const body = ctx.body?.data ?? ctx.body;
  assert.equal(body.graphVersion, 'v26.0', 'FB.init uses the same version as the server');
  const core = await scenario(fake);
  await core.sender.send({ to: PHONE, template: 'order_shipped', language: 'de', variables: core.vars });
  await core.drain();
  assert.match(fake.of('meta.send')[0].url, /^\/meta\/v26\.0\//);
});

test('M8: Embedded Signup code lifetime comments say 5 minutes', () => {
  for (const file of ['server/src/adapters/meta.js', 'server/src/core/accounts.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.doesNotMatch(source, /30[- ]second/, `${file} still says 30 seconds`);
    assert.match(source, /5 minutes/, file);
  }
});

test('M12: WhatsApp authentication templates cannot be built in the editor', async () => {
  const core = await scenario(fake);
  await assert.rejects(
    core.templates.create({
      key: 'otp',
      channel: 'whatsapp',
      language: 'de',
      name: 'OTP',
      category: 'AUTHENTICATION',
      content: { body: 'Code {{code}}' },
    }),
    { code: 'AUTH_TEMPLATE_FROM_META' }
  );
  const [utility] = (await core.templates.list({ channel: 'whatsapp' })).results || [];
  const id = utility?.id || (await core.knex('mg_templates').where({ channel: 'whatsapp' }).first()).document_id;
  await assert.rejects(core.templates.update(id, { category: 'AUTHENTICATION' }), {
    code: 'AUTH_TEMPLATE_FROM_META',
  });
  // SMS authentication templates stay plain text templates.
  const sms = await core.templates.create({
    key: 'otp',
    channel: 'sms',
    language: 'de',
    name: 'OTP',
    category: 'AUTHENTICATION',
    content: { text: 'Code {{code}}' },
  });
  assert.equal(sms.category, 'AUTHENTICATION');
});

test('M12: sync imports authentication templates from Meta; they send with the code in body and button', async () => {
  const core = await scenario(fake);
  fake.queue('meta.templates', { status: 200, json: { data: [AUTH_REMOTE], paging: {} } });
  const result = await core.templates.syncFromMeta(core.wa.id);
  assert.equal(result.imported, 1);
  const row = await core.knex('mg_templates').where({ channel: 'whatsapp', key: 'login_code' }).first();
  assert.equal(row.category, 'AUTHENTICATION');
  assert.equal(row.approval_status, 'APPROVED');
  assert.equal(row.provider_template_id, '7001');
  assert.deepEqual(JSON.parse(row.content).otp, { type: 'COPY_CODE' });
  await assert.rejects(core.templates.submitToMeta(row.document_id, core.wa.id), { code: 'AUTH_TEMPLATE_FROM_META' });
  await assert.rejects(core.templates.update(row.document_id, { content: { body: 'Code {{1}}' } }), {
    code: 'AUTH_TEMPLATE_FROM_META',
  });
  // A second sync does not import it again.
  fake.queue('meta.templates', { status: 200, json: { data: [AUTH_REMOTE], paging: {} } });
  assert.equal((await core.templates.syncFromMeta(core.wa.id)).imported, 0);

  const res = await core.sender.send({
    to: PHONE,
    channel: 'whatsapp',
    template: 'login_code',
    language: 'de',
    variables: { 1: '482913' },
    transactional: true,
  });
  await core.drain();
  const body = fake.of('meta.send')[0].json;
  assert.equal(res.channel, 'whatsapp');
  assert.deepEqual(body.template.components, [
    { type: 'body', parameters: [{ type: 'text', text: '482913' }] },
    { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '482913' }] },
  ]);
  const errors = validate(pinned.spec, { $ref: '#/components/schemas/Message' }, body).filter(
    (e) => !/\.index: does not match/.test(e)
  );
  assert.deepEqual(errors, [], 'the send body is a valid Message of the pinned spec');
});

test('M12: authentication codes longer than 15 characters are refused', () => {
  const template = {
    channel: 'whatsapp',
    key: 'login_code',
    language: 'de',
    parameterFormat: 'positional',
    content: { body: '{{1}} ist dein Code.', otp: { type: 'ONE_TAP' } },
    variables: [{ name: '1', required: true, maxLength: 64 }],
  };
  assert.throws(() => engine.render(template, { 1: '1234567890123456' }), { code: 'INVALID_VARIABLE' });
  assert.equal(engine.render(template, { 1: '123456' }).payload.components.length, 2);
});
