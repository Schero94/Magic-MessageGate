'use strict';

/**
 * Sandbox provider: a deterministic, in-process stand-in for Meta, Telegram,
 * seven.io and Twilio. Enabled with plugin config `providers.mode:
 * 'sandbox'`. Nothing leaves the process and nothing is charged.
 *
 * Outcomes depend on the recipient (see testing/numbers.js). A send returns
 * `simulated` statuses, which the outbox applies right after the send
 * through the same code path as real webhooks (monotonic timeline, fallback
 * chain, learned reachability). Telegram chats always end as `sent`
 * (the Bot API has no delivery receipts).
 */
const crypto = require('node:crypto');
const meta = require('./meta');
const twilio = require('./twilio');
const seven = require('./seven');
const telegram = require('./telegram');
const { REVIEW_STATUS } = require('./twilio-content');
const { scenarioOf } = require('../testing/numbers');
const { syntheticFile } = require('../utils/filetype');

const CHANNEL = { meta: 'whatsapp', telegram: 'telegram', seven: 'sms', twilio: 'sms' };
const UNDELIVERED = { whatsapp: 'META_131049', rcs: 'TWILIO_30006', sms: 'SEVEN_NOTDELIVERED' };
/** Twilio's own numbers for the same outcomes on WhatsApp. */
const TWILIO_WHATSAPP = { META_131049: 'TWILIO_63049', META_131026: 'TWILIO_63024' };

/** seven.io webhooks registered in sandbox mode, per API key (this process only). */
const sandboxHooks = new Map();
let sandboxHookId = 1000;

/**
 * @param {object} config - Account config.
 * @returns {Array<object>} The hook list of that account.
 */
const hooksOf = (config) => {
  const key = String(config?.apiKey || '');
  if (!sandboxHooks.has(key)) sandboxHooks.set(key, []);
  return sandboxHooks.get(key);
};

/**
 * @param {string} provider
 * @param {string} channel
 * @returns {string}
 */
const messageId = (provider, channel) => {
  const hex = crypto.randomBytes(16).toString('hex');
  return provider === 'twilio' ? `SM${hex}` : `sbx_${channel}_${hex}`;
};

/**
 * @param {string} provider
 * @param {string} channel
 * @param {string} to
 * @param {boolean} [poll] - A Telegram poll; the result names it.
 * @returns {object} Adapter send result.
 */
function outcome(provider, channel, to, poll = false) {
  const named = (code) => (provider === 'twilio' && TWILIO_WHATSAPP[code]) || code;
  const accepted = (simulated) => ({
    outcome: 'accepted',
    providerMessageId: messageId(provider, channel),
    code: null,
    retryAfterMs: null,
    accountProblem: false,
    simulated: simulated.map((s) => (s.code ? { ...s, code: named(s.code) } : s)),
  });
  if (channel === 'telegram') return { ...accepted([]), ...(poll ? { providerRef: messageId(provider, 'poll') } : {}) };
  const scenario = scenarioOf(to);
  if (scenario === 'rejected') {
    return {
      outcome: 'rejected',
      providerMessageId: null,
      code: 'SANDBOX_REJECTED',
      retryAfterMs: null,
      accountProblem: false,
    };
  }
  if (scenario === 'uncertain') {
    return {
      outcome: 'ambiguous',
      providerMessageId: null,
      code: 'TIMEOUT',
      retryAfterMs: null,
      accountProblem: false,
    };
  }
  if (scenario === 'noReceipt') return accepted([]);
  if (scenario === 'held' && channel === 'whatsapp' && provider === 'meta') {
    // Template pacing (issue #18): accepted but held; the status webhook never comes in the sandbox.
    return { ...accepted([]), held: true, code: 'META_HELD_FOR_QUALITY_ASSESSMENT' };
  }
  if (scenario === 'notOnWhatsApp' && channel === 'whatsapp')
    return accepted([{ status: 'failed', code: 'META_131026' }]);
  if (scenario === 'rcsNotCapable' && channel === 'rcs') return accepted([{ status: 'failed', code: 'TWILIO_63036' }]);
  if (scenario === 'undelivered' || scenario === 'inactive') {
    return accepted([{ status: 'failed', code: UNDELIVERED[channel] || 'SANDBOX_UNDELIVERED' }]);
  }
  const statuses = [{ status: 'delivered' }];
  if (scenario === 'read' && (channel === 'whatsapp' || channel === 'rcs')) statuses.push({ status: 'read' });
  return accepted(statuses);
}

/**
 * @param {string} provider - meta | telegram | seven | twilio
 * @returns {object} Adapter with the same methods as the live one.
 */
function forProvider(provider) {
  return {
    channel: CHANNEL[provider],
    provider,
    sandbox: true,
    TEMPLATE_STATUSES: meta.TEMPLATE_STATUSES,
    // Template webhook events without a status of their own (REINSTATED,
    // UNARCHIVED, LOCKED): the core re-reads the template; the sandbox has
    // no remote copy, so the core's fallback applies (REINSTATED = APPROVED).
    TEMPLATE_REFRESH_EVENTS: meta.TEMPLATE_REFRESH_EVENTS,
    STATUS: twilio.STATUS,
    DLR_STATUS: seven.DLR_STATUS,
    WHATSAPP_SANDBOX: twilio.WHATSAPP_SANDBOX,
    refuses: { meta: meta.refuses, twilio: twilio.refuses }[provider],
    needsContent: provider === 'twilio' ? twilio.needsContent : undefined,
    async send({ to, channel, payload }) {
      return outcome(provider, channel || CHANNEL[provider], String(to), payload?.kind === 'poll');
    },
    async testConnection() {
      const info = provider === 'telegram' ? { username: 'sandbox_bot' } : provider === 'seven' ? { balance: 0 } : {};
      return { ok: true, code: null, info: { ...info, sandbox: true } };
    },
    async setWebhook() {
      return { ok: true, code: null, updates: telegram.UPDATES };
    },
    async listHooks({ config }) {
      return { ok: true, code: null, hooks: hooksOf(config).map((h) => ({ ...h })) };
    },
    async createHook({ config, targetUrl, eventType }) {
      const id = String((sandboxHookId += 1));
      hooksOf(config).push({ id, targetUrl, eventType, requestMethod: 'JSON', enabled: true });
      return { ok: true, code: null, id };
    },
    async deleteHook({ config, id }) {
      const list = hooksOf(config);
      const at = list.findIndex((h) => h.id === String(id));
      if (at < 0) return { ok: false, code: 'SEVEN_HOOKS' };
      list.splice(at, 1);
      return { ok: true, code: null };
    },
    async listTemplates() {
      return [];
    },
    async getTemplate() {
      return { ok: false, code: 'SANDBOX_NO_REMOTE' };
    },
    async submitTemplate() {
      return { ok: true, id: String(crypto.randomInt(100000, 999999999)), status: 'APPROVED', code: null };
    },
    async uploadSample() {
      return { ok: true, handle: `4::sandbox-${crypto.randomBytes(6).toString('hex')}`, code: null };
    },
    async createContent() {
      return { ok: true, sid: `HX${crypto.randomBytes(16).toString('hex')}`, code: null };
    },
    async submitForReview() {
      return { ok: true, status: REVIEW_STATUS.approved, reason: null, code: null };
    },
    async reviewStatus() {
      return { ok: true, status: REVIEW_STATUS.approved, reason: null, code: null, gone: false };
    },
    async listContents() {
      return { ok: true, code: null, complete: false, items: [] };
    },
    async deleteContent() {
      return { ok: true, code: null };
    },
    async whatsappSender({ number }) {
      const sender = { sid: `XE${number.replace(/\D/g, '').padStart(32, '0')}`, status: 'ONLINE' };
      return { ok: true, code: null, sender: { ...sender, callbackUrl: null, statusCallbackUrl: null } };
    },
    async setSenderWebhook() {
      return { ok: true, code: null };
    },
    async lookup({ e164 }) {
      return { ok: true, valid: scenarioOf(e164) !== 'inactive', lineType: 'mobile', code: null };
    },
    async hlr({ e164 }) {
      const inactive = scenarioOf(e164) === 'inactive';
      return {
        ok: true,
        code: null,
        valid: inactive ? 'not_valid' : 'valid',
        reachable: inactive ? 'bad_number' : 'reachable',
        ported: 'assumed_not_ported',
        roaming: 'not_roaming',
        network: 'Sandbox Mobile',
        networkType: 'mobile',
      };
    },
    async downloadMedia({ ref, maxBytes }) {
      if (ref?.expired) return { ok: false, code: 'MEDIA_EXPIRED' };
      if (Number(ref?.size) > maxBytes) return { ok: false, code: 'MEDIA_TOO_LARGE' };
      const bytes = ref?.mismatch
        ? Buffer.from('not the declared type')
        : syntheticFile(ref?.mime, Number(ref?.size) || 1024);
      return { ok: true, bytes, mime: ref?.mime || null, code: null };
    },
    async answerCallback() {
      return { ok: true };
    },
    async exchangeCode() {
      return { ok: true, accessToken: `EAAsandbox${crypto.randomBytes(8).toString('hex')}`, code: null };
    },
    async subscribeApp() {
      return { ok: true, code: null };
    },
    async registerNumber() {
      return { ok: true, code: null };
    },
    async startBusinessAppSync() {
      return { ok: true, code: null };
    },
  };
}

module.exports = { forProvider, outcome };
