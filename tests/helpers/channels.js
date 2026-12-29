'use strict';

/**
 * A core with an account on every channel, and signed provider webhooks for
 * it: what a tap, a vote, a typed number or a delivery report looks like
 * when it comes in from Meta, Twilio, Telegram or seven.io.
 */
const crypto = require('node:crypto');
const { makeCore, addAccount, CREDS, PHONE } = require('./core');
const { DEFAULTS } = require('../../server/src/core/settings');
const { signMeta, signTwilio, signSeven } = require('../../server/src/utils/signatures');

const SERVICE = `MG${'c'.repeat(32)}`;

/** A question with three answers and one link, in the form the builder stores. */
const QUESTION = {
  title: 'Dein Termin',
  text: 'Hallo {{name}}, passt *{{date}}*?',
  footer: 'Autohaus Muster',
  answers: {
    kind: 'buttons',
    options: [
      { title: 'Ja', payload: 'yes' },
      { title: 'Nein', payload: 'no' },
      { title: 'Verschieben', payload: 'move' },
    ],
  },
};

const VARS = { name: 'Ana', date: 'Montag' };

/**
 * @param {object} core
 * @returns {Promise<object>} Account rows by channel.
 */
async function connectAll(core) {
  const rcs = await core.accounts.create({
    channel: 'rcs',
    provider: 'twilio',
    name: 'RCS',
    config: { ...CREDS.twilio, messagingServiceSid: SERVICE },
  });
  const created = {
    rcs,
    whatsapp: await addAccount(core, 'meta'),
    telegram: await addAccount(core, 'telegram'),
    sms: await addAccount(core, 'seven'),
  };
  // "Test connection" registers the Telegram webhook, including poll votes.
  await core.accounts.testConnection(created.telegram.id);
  const rows = {};
  for (const [channel, dto] of Object.entries(created)) rows[channel] = await core.accounts.getRow(dto.id);
  return rows;
}

/**
 * A contact who can be reached on every channel.
 *
 * @param {object} core
 * @param {string} phone
 * @param {string} chatId
 * @param {string[]} [channels] - Channels with consent.
 * @returns {Promise<object>} Contact row.
 */
async function reachable(core, phone, chatId, channels = ['rcs', 'whatsapp', 'telegram', 'sms']) {
  const { row } = await core.contacts.upsertByPhone(phone, { country: 'DE' });
  for (const channel of channels) await core.contacts.setConsent(row.id, channel, 'granted', 'test');
  if (chatId) await core.contacts.consumeLinkToken(await core.contacts.createLinkToken(row.id), chatId);
  return core.contacts.getRowById(row.id);
}

/**
 * Hands a signed request to the core of the same process.
 *
 * @param {object} core
 * @returns {(provider: string, account: object, request: object) => Promise<{status: number}>}
 */
const toCore = (core) => (provider, account, request) =>
  core.webhooks[provider](account, { ...request, method: 'POST', body: request.body, params: request.body });

/**
 * Signed webhooks of all providers for one core.
 *
 * @param {object} core
 * @param {object} accounts - From `connectAll`.
 * @param {(provider: string, account: object, request: {headers: object, rawBody: Buffer, body: object, url: string}) => Promise<any>} [deliver]
 * @returns {object}
 */
function hooks(core, accounts, deliver = toCore(core)) {
  const unique = () => crypto.randomBytes(8).toString('hex');
  const urlOf = (provider, account) =>
    `https://cms.example.test/api/magic-messagegate/webhooks/${provider}/${account.webhook_path}`;
  const seconds = () => String(Math.floor(core.ctx.now() / 1000));

  const meta = (value) => {
    const body = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: CREDS.meta.wabaId,
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: CREDS.meta.phoneNumberId },
                ...value,
              },
            },
          ],
        },
      ],
    };
    const rawBody = Buffer.from(JSON.stringify(body));
    const headers = { 'x-hub-signature-256': signMeta(rawBody, CREDS.meta.appSecret) };
    return deliver('meta', accounts.whatsapp, { headers, rawBody, body, url: urlOf('meta', accounts.whatsapp) });
  };
  const twilio = (fields) => {
    const url = urlOf('twilio', accounts.rcs);
    const body = { AccountSid: CREDS.twilio.accountSid, ...fields };
    const headers = {
      'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': signTwilio(url, body, CREDS.twilio.authToken),
    };
    return deliver('twilio', accounts.rcs, {
      headers,
      rawBody: Buffer.from(new URLSearchParams(body).toString()),
      body,
      url,
    });
  };
  const telegram = (update) => {
    const { secretToken } = core.accounts.configOf(accounts.telegram);
    const body = { update_id: crypto.randomInt(1, 2 ** 31), ...update };
    return deliver('telegram', accounts.telegram, {
      headers: { 'x-telegram-bot-api-secret-token': secretToken },
      rawBody: Buffer.from(JSON.stringify(body)),
      body,
      url: urlOf('telegram', accounts.telegram),
    });
  };
  const seven = (event, data) => {
    const url = urlOf('seven', accounts.sms);
    const body = { webhook_event: event, data };
    const rawBody = Buffer.from(JSON.stringify(body));
    const timestamp = seconds();
    const nonce = unique();
    const signature = signSeven({
      signingKey: CREDS.seven.signingKey,
      timestamp,
      nonce,
      method: 'POST',
      url,
      rawBody,
    });
    const headers = { 'x-signature': signature, 'x-timestamp': timestamp, 'x-nonce': nonce };
    return deliver('seven', accounts.sms, { headers, rawBody, body, url });
  };

  return {
    meta,
    twilio,
    telegram,
    seven,
    /** Delivery report for a stored message. */
    status(row, status, code) {
      if (row.channel === 'whatsapp')
        return meta({
          statuses: [
            {
              id: row.provider_message_id,
              status,
              timestamp: seconds(),
              ...(code ? { errors: [{ code }] } : {}),
            },
          ],
        });
      if (row.channel === 'rcs')
        return twilio({
          MessageSid: row.provider_message_id,
          MessageStatus: status === 'failed' ? 'undelivered' : status,
          ...(code ? { ErrorCode: String(code) } : {}),
        });
      return seven('dlr', {
        msg_id: row.provider_message_id,
        status: status === 'failed' ? 'NOTDELIVERED' : 'DELIVERED',
        timestamp: seconds(),
      });
    },
    /** The contact taps a button (or types the number in an SMS). */
    answer(row, phone, chatId, { title, payload, number }) {
      if (row.channel === 'whatsapp')
        return meta({
          contacts: [{ wa_id: phone.slice(1), profile: { name: 'Synthetic' } }],
          messages: [
            {
              from: phone.slice(1),
              id: `wamid.IN${unique()}`,
              timestamp: seconds(),
              type: 'button',
              button: { payload, text: title },
              context: { id: row.provider_message_id },
            },
          ],
        });
      if (row.channel === 'rcs')
        return twilio({
          MessageSid: `SM${crypto.randomBytes(16).toString('hex')}`,
          From: `rcs:${phone}`,
          To: 'rcs:synthetic_agent',
          Body: title,
          ButtonPayload: payload,
          ButtonText: title,
          OriginalRepliedMessageSid: row.provider_message_id,
        });
      if (row.channel === 'telegram')
        return telegram({
          callback_query: {
            id: unique(),
            from: { id: Number(chatId) },
            data: payload,
            message: {
              message_id: Number(row.provider_message_id.split(':').pop()),
              chat: { id: Number(chatId), type: 'private' },
              reply_markup: { inline_keyboard: [[{ text: title, callback_data: payload }]] },
            },
          },
        });
      return seven('sms_mo', { id: unique(), sender: phone, text: String(number), time: seconds() });
    },
  };
}

/**
 * Core with every channel connected, one reachable contact and signed webhooks.
 *
 * @param {object} fake - Fake providers.
 * @param {{settings?: object, routing?: object, channels?: string[], files?: object, config?: object}} [options]
 * @returns {Promise<object>}
 */
async function allChannels(fake, { settings, routing, channels, ...options } = {}) {
  const clock = { t: 1_800_000_000_000 };
  const core = await makeCore({ providers: fake.providers, now: () => clock.t, ...options });
  if (settings || routing)
    await core.settings.save({ ...DEFAULTS, ...settings, routing: { ...DEFAULTS.routing, ...routing } }, 0);
  core.advance = (ms) => {
    clock.t += ms;
  };
  core.rows = await connectAll(core);
  core.hook = hooks(core, core.rows);
  core.contact = await reachable(core, PHONE, '424242', channels);
  /** Worker rounds until nothing is due, including the next channel. */
  core.work = async () => {
    for (let i = 0; i < 20; i += 1) {
      const moved = await core.outbox.advance();
      if (!(await core.outbox.tick()).claimed && !moved) return;
    }
  };
  /** Saves a cross-channel message and gets WhatsApp and RCS approved. */
  core.compose = async (message = QUESTION, extra = {}) => {
    const dto = await core.compositions.create({
      key: 'appointment',
      language: 'de',
      name: 'Termin',
      channels: ['rcs', 'whatsapp', 'telegram', 'sms'],
      message,
      ...extra,
    });
    await core.approve(dto.key);
    return core.compositions.get(dto.id);
  };
  core.approve = async (key = 'appointment') => {
    await core.templates.applyProviderStatus({ name: key, language: 'de', status: 'APPROVED' });
    const [rcs] = (await core.templates.list({ channel: 'rcs' })).filter((t) => t.key === key);
    if (rcs?.approvalStatus === 'DRAFT') await core.templates.submitToTwilio(rcs.id, core.rows.rcs.document_id);
  };
  core.sendIt = (extra = {}) =>
    core.sender.send({ to: PHONE, template: 'appointment', language: 'de', variables: VARS, ...extra });
  core.rowsOf = () => core.knex('mg_messages').orderBy('id');
  core.inboundRows = () => core.knex('mg_inbound').orderBy('id');
  return core;
}

module.exports = { allChannels, connectAll, reachable, hooks, QUESTION, VARS, SERVICE };
