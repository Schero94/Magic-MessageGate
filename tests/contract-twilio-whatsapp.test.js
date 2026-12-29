'use strict';

/**
 * Contract: WhatsApp through Twilio (messages, Content resources, reviews,
 * senders) against Twilio's official OpenAPI, pinned like in
 * contract-twilio.test.js. Rules the documents cannot express (lengths,
 * which part may be a variable) come from Twilio's reference pages; the
 * page is named next to the check.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const api = require('./contract/specs/twilio_api.json');
const content = require('./contract/specs/twilio_content.json');
const messaging = require('./contract/specs/twilio_messaging.json');
const {
  validate,
  flatten,
  formToObject,
  requestSchema,
  responseSchema,
  responseExamples,
  queryParameters,
} = require('./contract/validator');
const { capture } = require('./contract/capture');
const twilio = require('../server/src/adapters/twilio');
const { templateContent, contentVariables, windowContent } = require('../server/src/adapters/twilio-content');

const MESSAGES = '/2010-04-01/Accounts/{AccountSid}/Messages.json';
const CONTENT = '/v1/Content';
const REVIEW = '/v1/Content/{ContentSid}/ApprovalRequests/whatsapp';
const REVIEWS = '/v1/Content/{Sid}/ApprovalRequests';
const LIST = '/v1/ContentAndApprovals';
const SENDERS = '/v2/Channels/Senders';
const SENDER = '/v2/Channels/Senders/{Sid}';
const SID = `AC${'a'.repeat(32)}`;
const HX = `HX${'d'.repeat(32)}`;
const config = { accountSid: SID, authToken: 'b'.repeat(32), from: '+15005550006' };

/** @param {object} spec @param {object} schema @param {*} value @param {string} what */
const ok = (spec, schema, value, what) => {
  const errors = validate(spec, schema, value);
  assert.deepEqual(errors, [], `${what}:\n${errors.join('\n')}`);
};

/** @param {object} spec @param {string} method @param {string} path @param {string} status @returns {object} First example that is not empty. */
function example(spec, method, path, status) {
  const all = responseExamples(spec, method, path, status);
  const [name] = Object.keys(all).filter((n) => n !== 'readEmpty');
  return structuredClone(all[name] || all.readEmpty);
}

/** @param {object} types - Content types as sent to Twilio. */
function okTypes(types) {
  const body = { friendly_name: 'x', language: 'de', variables: { 1: 'a' }, types };
  ok(content.spec, requestSchema(content.spec, 'post', CONTENT, 'application/json'), body, 'content body');
}

/** @param {object} types @returns {string[]} Numbers of the variables in the order they are used. */
const numbers = (types) => [...JSON.stringify(types).matchAll(/\{\{(\d+)\}\}/g)].map((m) => m[1]);

test('twilio whatsapp contract: messages use documented fields and whatsapp: addresses', async () => {
  const schema = requestSchema(api.spec, 'post', MESSAGES, 'application/x-www-form-urlencoded');
  const documented = Object.keys(flatten(api.spec, schema).properties);
  const [accepted] = Object.values(responseExamples(api.spec, 'post', MESSAGES, '201'));
  const service = { ...config, from: undefined, messagingServiceSid: `MG${'c'.repeat(32)}` };
  const cases = [
    [
      { config, payload: { kind: 'text', text: 'Hallo' } },
      { From: 'whatsapp:+15005550006', Body: 'Hallo' },
    ],
    [
      { config: service, payload: { kind: 'media', link: 'https://cms.example.test/a.png', caption: 'Bild' } },
      {
        MessagingServiceSid: service.messagingServiceSid,
        MediaUrl: 'https://cms.example.test/a.png',
        Body: 'Bild',
      },
    ],
    [
      { config, payload: { kind: 'template', twilio: { [SID]: { contentSid: HX, contentVariables: { 1: 'Ana' } } } } },
      { From: 'whatsapp:+15005550006', ContentSid: HX, ContentVariables: '{"1":"Ana"}' },
    ],
    [
      { config, payload: { contentSid: HX, contentVariables: {} } },
      { From: 'whatsapp:+15005550006', ContentSid: HX },
    ],
  ];
  for (const [input, expected] of cases) {
    const io = capture();
    io.answer(201, accepted);
    const res = await twilio.send({
      ...input,
      channel: 'whatsapp',
      to: '+4915123456789',
      statusCallbackUrl: 'https://cms.example.test/api/magic-messagegate/webhooks/twilio/x',
      fetchImpl: io.fetchImpl,
    });
    const { form } = io.requests[0];
    for (const key of form.keys()) assert.ok(documented.includes(key), `${key} is a documented field`);
    ok(api.spec, schema, formToObject(api.spec, schema, form), 'message');
    const { To, StatusCallback, ...rest } = Object.fromEntries(form);
    assert.equal(To, 'whatsapp:+4915123456789');
    assert.match(StatusCallback, /^https:/);
    assert.deepEqual(rest, expected);
    assert.equal(res.providerMessageId, accepted.sid);
  }
});

test('twilio whatsapp contract: a template becomes a documented Content resource', () => {
  const template = {
    parameterFormat: 'named',
    variables: [
      { name: 'name', example: 'Ana' },
      { name: 'order', example: '1042' },
      { name: 'code', example: 'SAVE10' },
    ],
    content: {
      header: { format: 'IMAGE', fileId: 1 },
      body: 'Hallo {{name}},\nBestellung {{order}} ist da, {{name}}.',
      footer: 'Shop',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Danke', payload: 'thanks' },
        { type: 'URL', text: 'Ansehen', url: 'https://shop.example.test/o/{{order}}' },
        { type: 'PHONE_NUMBER', text: 'Anrufen', phone: '+4930123456' },
        { type: 'COPY_CODE', variable: 'code' },
      ],
    },
  };
  const built = templateContent(template, 'https://cms.example.test/uploads/box.png');
  okTypes(built.types);
  const card = built.types['whatsapp/card'];
  // https://www.twilio.com/docs/content/whatsappcard : footer, titles and phone numbers stand without variables.
  assert.equal(card.footer, 'Shop');
  assert.deepEqual(
    card.actions.map((a) => [a.title, a.phone, a.id].filter(Boolean).join('|')),
    ['Danke|thanks', 'Ansehen', 'Anrufen|+4930123456', '']
  );
  // https://www.twilio.com/docs/content/using-variables-with-content-api : numbered from 1 without gaps, samples for all.
  const used = [...new Set(numbers(built.types))].sort();
  assert.deepEqual(used, Object.keys(built.variables).sort());
  assert.deepEqual(
    used,
    used.map((_, i) => String(i + 1))
  );
  // https://www.twilio.com/docs/content/twilio-media : domain in the resource, file suffix in the sample.
  assert.match(card.media[0], /^https:\/\/cms\.example\.test\/\{\{\d\}\}$/);
  assert.equal(built.variables[card.media[0].match(/\d+/)[0]], 'uploads/box.png');

  const filled = contentVariables(
    built,
    { name: 'Ana\nMaria', order: '77', code: 'A'.repeat(30) },
    'https://cms.example.test/uploads/other.png'
  ).contentVariables;
  assert.deepEqual(Object.keys(filled).sort(), used);
  // https://www.twilio.com/docs/api/errors/21656
  for (const value of Object.values(filled)) assert.doesNotMatch(value, /^\s*$|[\n\t]| {5}/);
  assert.ok(Object.values(filled).includes('A'.repeat(15)), 'a copy code has at most 15 characters');
});

test('twilio whatsapp contract: plain templates use the text and media types', () => {
  const plain = { parameterFormat: 'named', variables: [], content: { body: 'Hallo' } };
  okTypes(templateContent(plain, null).types);
  assert.deepEqual(templateContent(plain, null).types, { 'twilio/text': { body: 'Hallo' } });
  const media = templateContent(plain, 'https://cms.example.test/a.pdf').types;
  okTypes(media);
  assert.deepEqual(Object.keys(media), ['twilio/media']);
});

test('twilio whatsapp contract: values Twilio would refuse are found before sending', () => {
  const approval = { order: ['name', '@media'], mediaBase: 'https://cms.example.test/' };
  assert.deepEqual(contentVariables(approval, { name: ' ' }, 'https://cms.example.test/a.png'), {
    code: 'MISSING_VARIABLE',
    field: 'name',
  });
  for (const other of [null, 'https://cdn.example.test/a.png', 'http://cms.example.test/a.png'])
    assert.equal(contentVariables(approval, { name: 'Ana' }, other).code, 'ATTACHMENT_UNSUPPORTED');
});

test('twilio whatsapp contract: buttons, links and lists inside the window are documented resources', () => {
  const buttons = [
    { id: 'yes', title: 'Ja' },
    { id: 'no', title: 'Nein', description: 'Lieber nicht' },
  ];
  const cases = [
    { kind: 'buttons', text: 'Passt das?\n\nBitte wählen.', header: { text: 'Termin' }, footer: 'Shop', buttons },
    {
      kind: 'buttons',
      text: 'Bild',
      header: { mediaType: 'image', link: 'https://cms.example.test/uploads/a.png?v=1' },
      buttons,
    },
    { kind: 'cta', text: 'Mehr dazu', link: { title: 'Öffnen', url: 'https://shop.example.test/a?b=1' } },
    { kind: 'cta', text: 'Startseite', link: { title: 'Öffnen', url: 'https://shop.example.test' } },
    { kind: 'list', text: 'Wann?', header: { text: 'Termin' }, footer: 'Shop', label: 'Auswählen', buttons },
  ];
  for (const payload of cases) {
    const built = windowContent(payload);
    okTypes(built.types);
    const used = [...new Set(numbers(built.types))].sort();
    assert.deepEqual(used, Object.keys(built.contentVariables).sort(), payload.kind);
    assert.deepEqual(used, Object.keys(built.samples).sort());
    for (const value of Object.values(built.contentVariables)) assert.doesNotMatch(value, /^\s*$|[\n\t]| {5}/);
    // Everybody with access to the Twilio account can read the samples.
    const secret = Object.values(built.samples).join('|');
    for (const word of ['Passt', 'Ja', 'Termin', 'Wann']) assert.ok(!secret.includes(word), `${word} is no sample`);
  }
});

test('twilio whatsapp contract: messages of one form share a resource, others do not', () => {
  const message = (text, ...titles) =>
    windowContent({ kind: 'buttons', text, buttons: titles.map((title, i) => ({ id: `b${i}`, title })) }).shape;
  assert.equal(message('Hallo Ana', 'Ja', 'Nein'), message('Guten Tag', 'Gern', 'Nie'));
  assert.notEqual(message('Hallo', 'Ja', 'Nein'), message('Hallo\nAna', 'Ja', 'Nein'));
  assert.notEqual(message('Hallo', 'Ja', 'Nein'), message('Hallo', 'Ja'));
});

test('twilio whatsapp contract: review requests and decisions', async () => {
  const answer = example(content.spec, 'post', REVIEW, '201');
  ok(content.spec, responseSchema(content.spec, 'post', REVIEW, '201'), answer, 'review example');
  const io = capture();
  io.answer(201, answer);
  const res = await twilio.submitForReview({
    config,
    sid: HX,
    name: 'order_v1_ab12cd',
    category: 'UTILITY',
    fetchImpl: io.fetchImpl,
  });
  const [req] = io.requests;
  assert.equal(req.method, 'POST');
  assert.equal(req.url.href, `https://content.twilio.com/v1/Content/${HX}/ApprovalRequests/whatsapp`);
  ok(content.spec, requestSchema(content.spec, 'post', REVIEW, 'application/json'), req.json, 'review body');
  // Twilio: lower case letters, digits and underscores only.
  assert.match(req.json.name, /^[a-z0-9_]+$/);
  assert.deepEqual(res, { ok: true, code: null, status: 'DRAFT', reason: null });

  const decision = example(content.spec, 'get', REVIEWS, '200');
  ok(content.spec, responseSchema(content.spec, 'get', REVIEWS, '200'), decision, 'decision example');
  io.answer(200, decision);
  const status = await twilio.reviewStatus({ config, sid: HX, fetchImpl: io.fetchImpl });
  assert.equal(io.requests[1].url.pathname, `/v1/Content/${HX}/ApprovalRequests`);
  assert.deepEqual(status, { ok: true, code: null, gone: false, status: 'APPROVED', reason: null });
  io.answer(404, { code: 20404 });
  assert.equal((await twilio.reviewStatus({ config, sid: HX, fetchImpl: io.fetchImpl })).gone, true);
});

test('twilio whatsapp contract: the list of reviews is read page by page from Twilio only', async () => {
  const answer = example(content.spec, 'get', LIST, '200');
  const io = capture();
  io.answer(200, {
    ...answer,
    meta: { ...answer.meta, next_page_url: 'https://evil.example.test/v1/x?PageSize=500&Page=1&PageToken=PAabc' },
  });
  io.answer(200, answer);
  const res = await twilio.listContents({ config, fetchImpl: io.fetchImpl });
  const query = queryParameters(content.spec, 'get', LIST);
  assert.equal(io.requests.length, 2);
  for (const { url } of io.requests) {
    assert.equal(url.origin + url.pathname, 'https://content.twilio.com/v1/ContentAndApprovals');
    for (const key of url.searchParams.keys()) assert.ok(query.has(key), `query ${key} is documented`);
  }
  assert.equal(io.requests[1].url.searchParams.get('PageToken'), 'PAabc');
  assert.equal(res.complete, true);
  assert.equal(res.items.length, 2 * answer.contents.length);
  const media = res.items.find((item) => item.name === 'Media Test');
  assert.equal(media.status, 'APPROVED');
  assert.equal(res.items[0].status, 'DRAFT', 'unsubmitted');
});

test('twilio whatsapp contract: a Content resource can be deleted', async () => {
  const io = capture();
  io.answer(204, undefined);
  assert.deepEqual(await twilio.deleteContent({ config, sid: HX, fetchImpl: io.fetchImpl }), { ok: true, code: null });
  assert.equal(io.requests[0].method, 'DELETE');
  assert.equal(io.requests[0].url.href, `https://content.twilio.com/v1/Content/${HX}`);
  assert.ok(content.spec.paths['/v1/Content/{Sid}'].delete.responses['204']);
});

test('twilio whatsapp contract: state and webhook of a number', async () => {
  const sender = example(messaging.spec, 'post', SENDER, '202');
  ok(messaging.spec, responseSchema(messaging.spec, 'post', SENDER, '202'), sender, 'sender example');
  const list = { ...example(messaging.spec, 'get', SENDERS, '200'), senders: [sender] };
  ok(messaging.spec, responseSchema(messaging.spec, 'get', SENDERS, '200'), list, 'list of senders');
  const io = capture();
  io.answer(200, list);
  const number = sender.sender_id.replace('whatsapp:', '');
  const found = await twilio.whatsappSender({ config, number, fetchImpl: io.fetchImpl });
  const { url } = io.requests[0];
  assert.equal(url.origin + url.pathname, 'https://messaging.twilio.com/v2/Channels/Senders');
  const query = queryParameters(messaging.spec, 'get', SENDERS);
  for (const key of url.searchParams.keys()) assert.ok(query.has(key), `query ${key} is documented`);
  assert.deepEqual(found.sender, {
    sid: sender.sid,
    status: 'VERIFYING',
    callbackUrl: sender.webhook.callback_url,
    statusCallbackUrl: sender.webhook.status_callback_url,
  });
  io.answer(202, sender);
  await twilio.setSenderWebhook({
    config,
    sid: sender.sid,
    callbackUrl: 'https://cms.example.test/api/magic-messagegate/webhooks/twilio/x',
    statusCallbackUrl: sender.webhook.status_callback_url,
    fetchImpl: io.fetchImpl,
  });
  const [, update] = io.requests;
  assert.equal(update.url.pathname, `/v2/Channels/Senders/${sender.sid}`);
  const schema = requestSchema(messaging.spec, 'post', SENDER, 'application/json');
  ok(messaging.spec, schema, update.json, 'sender body');
});
