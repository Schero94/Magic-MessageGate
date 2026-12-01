'use strict';

/**
 * Regression tests for the 2026-12-01 audit findings T1-T3, T5, S1, S3 and
 * TG1: Twilio signature validation like the official validator, the TwiML
 * answer, the RCS 63036 expiry, the MMS size cap with Twilio's fallback,
 * seven.io delivery report times and Telegram pacing. Synthetic data and
 * the local fake providers only.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { startFakeProviders } = require('./helpers/fake-providers');
const { scenario } = require('./helpers/scenario');
const { fakeStrapi, makeCtx } = require('./helpers/strapi');
const { CREDS, PHONE } = require('./helpers/core');
const { memoryFiles } = require('./helpers/files');
const webhookController = require('../server/src/controllers/webhooks');
const { verifyTwilio, signTwilio } = require('../server/src/utils/signatures');
const { sevenTime } = require('../server/src/core/webhooks');

let fake;
test.before(async () => {
  fake = await startFakeProviders();
});
test.after(() => fake.close());
test.beforeEach(() => fake.reset());

const TOKEN = CREDS.twilio.authToken;
const SID = `SM${'1'.repeat(32)}`;

/**
 * Independent signer (node:crypto), as Twilio documents it.
 *
 * @param {string} secret
 * @param {string} url
 * @param {Array<[string, string]>} pairs - Form fields, repeats allowed.
 * @param {'sha1'|'sha256'} [hash]
 * @returns {string}
 */
function sign(secret, url, pairs, hash = 'sha1') {
  const byKey = new Map();
  for (const [k, v] of pairs) byKey.set(k, [...(byKey.get(k) || []), v]);
  const data = [...byKey.keys()].sort().reduce(
    (acc, k) =>
      acc +
      [...new Set(byKey.get(k))]
        .sort()
        .map((v) => k + v)
        .join(''),
    url
  );
  return crypto.createHmac(hash, secret).update(Buffer.from(data, 'utf8')).digest('base64');
}

test('T1: the URL is validated with and without the default port', () => {
  const params = { MessageSid: SID, MessageStatus: 'delivered' };
  const plain = 'https://cms.example.test/api/magic-messagegate/webhooks/twilio/abc';
  const withPort = 'https://cms.example.test:443/api/magic-messagegate/webhooks/twilio/abc';
  assert.ok(verifyTwilio(plain, params, signTwilio(withPort, params, TOKEN), TOKEN), 'signed with :443');
  assert.ok(verifyTwilio(withPort, params, signTwilio(plain, params, TOKEN), TOKEN), 'signed without port');
  assert.equal(verifyTwilio(plain, params, signTwilio(plain, params, 'c'.repeat(32)), TOKEN), false);
});

test('T1: repeated form fields are kept and signed like Twilio does', async () => {
  const strapi = await fakeStrapi({ providers: fake.providers });
  const dto = await strapi.core.accounts.create({
    channel: 'sms',
    provider: 'twilio',
    name: 'tw',
    config: CREDS.twilio,
  });
  const path = dto.webhookUrl.split('/').pop();
  const url = `https://cms.example.test/api/magic-messagegate/webhooks/twilio/${path}`;
  const pairs = [
    ['MessageSid', SID],
    ['MessageStatus', 'sent'],
    ['Extra', 'b'],
    ['Extra', 'a'],
  ];
  const raw = new URLSearchParams(pairs).toString();
  const controller = webhookController({ strapi });
  const post = async (signature) => {
    const ctx = makeCtx({
      method: 'POST',
      params: { provider: 'twilio', path },
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature },
      raw,
      path: `/api/magic-messagegate/webhooks/twilio/${path}`,
    });
    await controller.receive(ctx);
    return ctx;
  };
  const ok = await post(sign(TOKEN, url, pairs));
  assert.equal(ok.status, 200, 'both values of the repeated field are part of the signature');
  // The old code kept only the last value; that signature must not pass.
  const lastOnly = await post(sign(TOKEN, url, pairs.slice(0, 3)));
  assert.equal(lastOnly.status, 401);
  // T2: the answer is an empty TwiML document.
  assert.equal(ok.type, 'text/xml');
  assert.match(String(ok.body), /<Response\/>$/);
});

test('T1: JSON bodies are checked with bodySHA256; shared keys sign with HMAC-SHA256', () => {
  const body = Buffer.from('{"MessageSid":"x"}');
  const hash = crypto.createHash('sha256').update(body).digest('hex');
  const url = `https://cms.example.test/hook?bodySHA256=${hash}`;
  const signature = sign(TOKEN, url, []);
  assert.ok(verifyTwilio(url, {}, signature, { authToken: TOKEN, rawBody: body }));
  assert.equal(
    verifyTwilio(url, {}, signature, { authToken: TOKEN, rawBody: Buffer.from('{"MessageSid":"y"}') }),
    false,
    'a changed body fails'
  );

  const keyId = 'webhooks_sharedkey_synthetic';
  const keySecret = 'synthetic-shared-key-secret-123';
  const formUrl = 'https://cms.example.test/hook';
  const params = { MessageSid: SID };
  const settings = `key=${keyId},algorithm=HMAC_SHA256`;
  const sha256 = sign(keySecret, formUrl, [['MessageSid', SID]], 'sha256');
  assert.ok(verifyTwilio(formUrl, params, sha256, { authToken: TOKEN, keys: { [keyId]: keySecret }, settings }));
  assert.equal(
    verifyTwilio(formUrl, params, sha256, { authToken: TOKEN, keys: {}, settings }),
    false,
    'an unknown key id fails'
  );
  assert.equal(
    verifyTwilio(formUrl, params, sign(TOKEN, formUrl, [['MessageSid', SID]]), {
      authToken: TOKEN,
      keys: { [keyId]: keySecret },
      settings,
    }),
    false,
    'with the settings header the auth token is not accepted'
  );
  assert.equal(
    verifyTwilio(formUrl, params, sha256, {
      authToken: TOKEN,
      keys: { [keyId]: keySecret },
      settings: `key=${keyId},algorithm=HMAC_MD5`,
    }),
    false,
    'unsupported algorithms fail'
  );
});

test('T3: a 63036 "not RCS capable" mark expires after 72 hours', async () => {
  const core = await scenario(fake);
  await core.contacts.setRcsCapability(core.contact.id, 'not_capable');
  let row = await core.contacts.getRowById(core.contact.id);
  assert.equal(core.contacts.rcsKnownNotCapable(row), true);
  core.advance(71 * 3_600_000);
  assert.equal(core.contacts.rcsKnownNotCapable(row), true);
  core.advance(2 * 3_600_000);
  row = await core.contacts.getRowById(core.contact.id);
  assert.equal(core.contacts.rcsKnownNotCapable(row), false, 'RCS is tried again');
});

test('T5: with twilioFallback on, RCS attachments must fit MMS (5 MB)', async () => {
  const files = memoryFiles();
  const core = await scenario(fake, { files });
  const rcs = await core.accounts.create({
    channel: 'rcs',
    provider: 'twilio',
    name: 'RCS',
    config: { ...CREDS.twilio, messagingServiceSid: `MG${'a'.repeat(32)}`, twilioFallback: true },
  });
  await core.contacts.setConsent(core.contact.id, 'rcs', 'granted', 'test');
  const big = files.add({ name: 'big.jpg', mime: 'image/jpeg', size: 6 * 1024, url: '/uploads/big.jpg' });
  const small = files.add({ name: 'small.jpg', mime: 'image/jpeg', size: 4 * 1024, url: '/uploads/small.jpg' });
  const plan = (fileId) => core.sender.preview({ to: PHONE, channel: 'rcs', text: 'Foto', attachment: { fileId } });
  assert.equal((await plan(big)).steps[0].code, 'ATTACHMENT_TOO_LARGE');
  assert.equal((await plan(small)).valid, true);
  await core.accounts.update(rcs.id, { config: { twilioFallback: false } });
  assert.equal((await plan(big)).valid, true, 'without the MMS fallback the RCS limit applies (16 MB)');
});

test('S1: seven.io times: fractional Unix seconds, plain seconds and the old date format', () => {
  assert.equal(sevenTime('1629785280.3369'), 1629785280337);
  assert.equal(sevenTime(1629786769), 1629786769000);
  assert.equal(sevenTime('1605878104'), 1605878104000);
  assert.equal(sevenTime('2021-08-24 08:08:00.000000'), Date.parse('2021-08-24T08:08:00.000'));
  assert.equal(sevenTime('2021-08-24T08:08:00+02:00'), Date.parse('2021-08-24T08:08:00+02:00'));
  assert.equal(sevenTime('yesterday'), null);
});

test('TG1: Telegram sends at most one message per second to a chat and 30 per second per bot', async () => {
  const core = await scenario(fake);
  await core.accounts.create({ channel: 'telegram', provider: 'telegram', name: 'TG', config: CREDS.telegram });
  const token = await core.contacts.createLinkToken(core.contact.id);
  await core.contacts.consumeLinkToken(token, '424242');
  for (const text of ['eins', 'zwei']) {
    await core.sender.send({ contactId: core.contact.document_id, channel: 'telegram', text });
  }
  await core.drain();
  assert.equal(fake.count('telegram.send'), 1, 'the second message to the chat waits');
  core.advance(1_000);
  await core.drain();
  assert.equal(fake.count('telegram.send'), 2);

  // 31 different chats in the same second: the bot default of 30 applies.
  fake.reset();
  core.advance(5_000);
  for (let i = 0; i < 31; i += 1) {
    const { row } = await core.contacts.upsertByPhone(`+49151000000${String(i).padStart(2, '0')}`);
    await core.contacts.setConsent(row.id, 'telegram', 'granted', 'test');
    const t = await core.contacts.createLinkToken(row.id);
    await core.contacts.consumeLinkToken(t, String(500000 + i));
    await core.sender.send({ contactId: row.document_id, channel: 'telegram', text: `n${i}` });
  }
  await core.drain(20);
  assert.equal(fake.count('telegram.send'), 30);
  core.advance(1_000);
  await core.drain();
  assert.equal(fake.count('telegram.send'), 31);
});
