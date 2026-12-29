'use strict';

/**
 * Steps shared by the tests for WhatsApp through Twilio: an installation with
 * one number, templates with Meta's decision, and signed webhooks.
 */
const { makeCore, CREDS, PHONE } = require('./core');
const { memoryFiles } = require('./files');
const { signTwilio } = require('../../server/src/utils/signatures');
const { DEFAULTS } = require('../../server/src/core/settings');

const NUMBER = '+4930111111';
const OWNER = CREDS.twilio.accountSid;
const LOGIN = { accountSid: OWNER, authToken: CREDS.twilio.authToken };
/** A second Twilio account with its own signature key. */
const OTHER_LOGIN = { accountSid: `AC${'d'.repeat(32)}`, authToken: 'e'.repeat(32) };
const MINUTE = 60_000;
const DAY = 86_400_000;

let sids = 0;
const sid = () => `SM${(sids += 1).toString(16).padStart(32, 'f')}`;
/** Inbound WhatsApp message to our number. */
const inbound = (fields) => ({ MessageSid: sid(), From: `whatsapp:${PHONE}`, To: `whatsapp:${NUMBER}`, ...fields });
const vars = { name: 'Ana', order: 'A-1' };

/**
 * @param {() => object} getFake - Running fake providers.
 * @returns {object} Steps bound to them.
 */
function twilioSteps(getFake) {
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
    for (const content of getFake().twilioContents.values())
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
    const core = await makeCore({ providers: getFake().providers, now: () => now, files, ...options });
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
   * @param {{accountSid: string, authToken: string}} [login] - Twilio account that signs.
   */
  async function hook(core, account, fields, login = LOGIN) {
    const row = await core.accounts.getRow(account.id);
    const url = `https://cms.example.test/api/magic-messagegate/webhooks/twilio/${row.webhook_path}`;
    const params = { AccountSid: login.accountSid, ...fields };
    const headers = { 'x-twilio-signature': signTwilio(url, params, login.authToken) };
    return core.webhooks.twilio(row, { headers, params, url });
  }

  return { twilioAccount, decide, twilioOnly, template, approved, dtoOf, drain, hook };
}

module.exports = { NUMBER, OWNER, LOGIN, OTHER_LOGIN, MINUTE, DAY, sid, inbound, vars, twilioSteps };
