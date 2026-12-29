'use strict';

/**
 * Load test of the channel cascade: many contacts at the same time, several
 * server processes on one database, and providers that behave like on a bad
 * day. A quarter of the contacts ends on each channel, reports come before
 * the answer to the send request, and every webhook is delivered twice, to
 * different processes.
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { fork } = require('node:child_process');
const { makeCore } = require('./core');
const { connectAll, hooks, QUESTION, SERVICE } = require('./channels');

const PROC = path.join(__dirname, 'load-proc.js');
const CHANNELS = ['rcs', 'whatsapp', 'telegram', 'sms'];
const ANSWERS = QUESTION.answers.options.map((option, i) => ({ ...option, number: i + 1 }));

const phoneOf = (i) => `+49151${String(20_000_000 + i)}`;
const chatOf = (i) => String(500_000 + i);
const indexOfPhone = (value) => Number(String(value).replace(/\D/g, '').slice(-8)) - 20_000_000;
/** Channel on which contact `i` can be reached. */
const lastChannel = (i) => CHANNELS[i % CHANNELS.length];
const answerOf = (i) => ANSWERS[i % ANSWERS.length];

/**
 * A pool of connections per process, like a load balancer has. The operating
 * system refuses hundreds of new connections in the same millisecond
 * (macOS: 128); waiting for a free connection counts as response time.
 */
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

/**
 * @param {string} url
 * @param {{headers?: object, body: string|Buffer}} request
 * @returns {Promise<{status: number, text: string}>}
 */
const post = (url, { headers = {}, body }) =>
  new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'POST', headers, agent }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(body);
  });

/**
 * Runs `task` for all items at once, like that many people at the same time.
 *
 * @param {any[]} items
 * @param {(item: any, i: number) => Promise<any>} task
 * @returns {Promise<{ms: number, results: any[], slowest: number}>}
 */
async function together(items, task) {
  const start = performance.now();
  let slowest = 0;
  const results = await Promise.all(
    items.map(async (item, i) => {
      const own = performance.now();
      const result = await task(item, i);
      slowest = Math.max(slowest, performance.now() - own);
      return result;
    })
  );
  return { ms: Math.round(performance.now() - start), results, slowest: Math.round(slowest) };
}

/**
 * @param {object} options
 * @param {import('knex').Knex} options.knex - Empty database (this process seeds and checks).
 * @param {string[]} options.target - Dialect and file or connection URL for the server processes.
 * @param {object} options.fake - Fake providers.
 * @param {number} [options.contacts]
 * @param {number} [options.processes]
 * @param {number} [options.intervalMs] - Worker interval.
 * @param {number} [options.latencyMs] - Answer time of the providers.
 * @returns {Promise<object>} Measured times in milliseconds.
 */
async function runLoad({ knex, target, fake, contacts = 200, processes = 4, intervalMs = 250, latencyMs = 100 }) {
  const people = Array.from({ length: contacts }, (_, i) => i);
  const core = await makeCore({ knex, providers: fake.providers });
  const accounts = await connectAll(core);
  const message = await core.compositions.create({
    key: 'appointment',
    language: 'de',
    name: 'Termin',
    channels: CHANNELS,
    message: QUESTION,
  });
  await core.templates.applyProviderStatus({ name: 'appointment', language: 'de', status: 'APPROVED' });
  await core.templates.submitToTwilio(message.templates.rcs.id, accounts.rcs.document_id);
  for (const i of people) {
    const { row } = await core.contacts.upsertByPhone(phoneOf(i), { country: 'DE' });
    for (const channel of CHANNELS) await core.contacts.setConsent(row.id, channel, 'granted', 'test');
    await core.contacts.consumeLinkToken(await core.contacts.createLinkToken(row.id), chatOf(i));
  }
  fake.reset();
  fake.setDelay(latencyMs);

  const config = JSON.stringify({
    providers: Object.fromEntries(Object.entries(fake.providers).map(([k, v]) => [k, { ...v, timeoutMs: 30_000 }])),
  });
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const servers = await Promise.all(
    Array.from({ length: processes }, async () => {
      const child = fork(PROC, [...target, config, String(intervalMs)], {
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        env,
      });
      const { port } = await new Promise((resolve, reject) => {
        child.once('message', resolve);
        child.once('exit', (code) => reject(new Error(`server process ended (${code})`)));
      });
      return { child, url: `http://127.0.0.1:${port}` };
    })
  );
  let turn = 0;
  const nextServer = () => servers[(turn += 1) % servers.length].url;

  const refused = [];
  /** Every webhook goes to two processes at the same moment. */
  const hook = hooks(core, accounts, async (provider, account, { headers, rawBody, url }) => {
    const once = async () => {
      const { status } = await post(`${nextServer()}${new URL(url).pathname}`, { headers, body: rawBody });
      if (status !== 200) refused.push(`${provider} ${status}`);
    };
    await Promise.all([once(), once()]);
  });
  const pending = new Set();
  const report = (...args) => {
    const job = hook.status(...args).finally(() => pending.delete(job));
    pending.add(job);
    return job;
  };

  let serial = 0;
  const reaches = (channel, i) => lastChannel(i) === channel;
  fake.handle('twilio.send', ({ form }) => {
    const i = indexOfPhone(form.To);
    const row = { channel: 'rcs', provider_message_id: `SM${String((serial += 1)).padStart(32, '0')}` };
    if (reaches('rcs', i)) report(row, 'delivered');
    else report(row, 'failed', 63036);
    return { status: 201, json: { sid: row.provider_message_id, status: 'queued' } };
  });
  fake.handle('meta.send', ({ json }) => {
    const i = indexOfPhone(json.to);
    if (!reaches('whatsapp', i) && i % 8 < 4)
      return { status: 400, json: { error: { code: 131026, message: 'Message undeliverable' } } };
    const row = { channel: 'whatsapp', provider_message_id: `wamid.LOAD${(serial += 1)}` };
    if (reaches('whatsapp', i)) for (const status of ['sent', 'delivered', 'read']) report(row, status);
    else report(row, 'failed', 131026);
    return { status: 200, json: { messaging_product: 'whatsapp', messages: [{ id: row.provider_message_id }] } };
  });
  fake.handle('telegram.send', ({ json }) =>
    reaches('telegram', Number(json.chat_id) - 500_000)
      ? undefined
      : { status: 403, json: { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' } }
  );

  try {
    const start = performance.now();
    const sends = await together(people, async (i) => {
      const body = JSON.stringify({
        to: phoneOf(i),
        template: 'appointment',
        language: 'de',
        variables: { name: `Kontakt ${i}`, date: 'Montag' },
        idempotencyKey: `load-${i}`,
      });
      const res = await post(`${nextServer()}/send`, { body });
      assert.equal(res.status, 200, res.text);
      return JSON.parse(res.text).id;
    });

    // Done when every contact has a message that arrived.
    let rows = [];
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      rows = await knex('mg_messages').orderBy('id');
      const open = rows.filter((row) => row.status === 'queued' || row.advance_at);
      const arrived = rows.filter((row) => row.channel === lastChannel(indexOf(row)) && row.status !== 'failed');
      if (!open.length && !pending.size && arrived.length === contacts) break;
      // Nothing moves an uncertain message on, so waiting would not help.
      if (rows.some((row) => row.status === 'uncertain')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const allReached = Math.round(performance.now() - start);
    const unknown = rows.filter((row) => row.status === 'uncertain');
    assert.deepEqual(
      unknown.map((row) => `${row.channel} ${row.error_code}`),
      [],
      'the providers answered every request'
    );

    /** @param {object} row @returns {number} Contact number (contacts were created in order). */
    function indexOf(row) {
      return row.contact_id - 1;
    }

    for (const i of people) {
      const own = rows.filter((row) => indexOf(row) === i);
      const wanted = CHANNELS.slice(0, CHANNELS.indexOf(lastChannel(i)) + 1);
      const what = `contact ${i} (${own.map((row) => `${row.channel} ${row.status} ${row.error_code || ''}`.trim()).join(', ')})`;
      assert.deepEqual(
        own.map((row) => row.channel),
        wanted,
        `${what}: one message per tried channel`
      );
      const statuses = own.map((row) => row.status);
      const last = { rcs: ['delivered'], whatsapp: ['read'], telegram: ['sent'], sms: ['sent'] }[lastChannel(i)];
      assert.deepEqual(statuses, [...wanted.slice(1).map(() => 'failed'), ...last], what);
    }
    const requested = (route, key) => {
      const seen = fake.of(route).map(key);
      assert.equal(new Set(seen).size, seen.length, `${route}: nobody got a message twice`);
      return seen.length;
    };
    const quarter = contacts / 4;
    assert.equal(
      requested('twilio.send', (r) => r.form.To),
      contacts
    );
    assert.equal(
      requested('meta.send', (r) => r.json.to),
      3 * quarter
    );
    assert.equal(
      requested('telegram.send', (r) => r.json.chat_id),
      2 * quarter
    );
    assert.equal(
      requested('seven.send', (r) => r.form.to),
      quarter
    );

    // Everybody answers at the same moment, on the channel they were reached on.
    const reached = people.map((i) => rows.filter((row) => indexOf(row) === i).at(-1));
    const answers = await together(people, (i) => hook.answer(reached[i], phoneOf(i), chatOf(i), answerOf(i)));
    const inbound = await knex('mg_inbound');
    assert.deepEqual(refused, [], 'every webhook was accepted');
    assert.equal(inbound.length, contacts, 'one answer per contact, although each came twice');
    for (const answer of inbound) {
      const i = answer.contact_id - 1;
      assert.equal(answer.kind, 'button');
      assert.equal(answer.button_payload, answerOf(i).payload, `contact ${i}`);
      assert.equal(answer.reply_to_message_id, reached[i].id, `contact ${i}: linked to the right message`);
      assert.equal(answer.channel, lastChannel(i));
    }

    const stats = await Promise.all(
      servers.map(
        ({ child }) =>
          new Promise((resolve) => {
            child.once('message', resolve);
            child.send('stop');
          })
      )
    );
    const sum = (key) => stats.reduce((total, stat) => total + stat[key], 0);
    assert.deepEqual(
      stats.flatMap((stat) => stat.errors),
      []
    );
    assert.equal(sum('received'), contacts, 'the app hears about every answer once');
    assert.equal(sum('fallback'), 6 * quarter, 'and about every change of channel once');
    return {
      contacts,
      processes,
      accepted: sends.ms,
      allReached,
      answers: answers.ms,
      slowestAnswer: answers.slowest,
    };
  } finally {
    for (const { child } of servers) if (child.connected) child.kill();
  }
}

module.exports = { runLoad, SERVICE };
