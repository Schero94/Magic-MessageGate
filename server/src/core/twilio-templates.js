'use strict';

/**
 * WhatsApp templates at Twilio: hand in for Meta's review, follow the
 * decision, import authentication templates.
 *
 * Twilio sends no webhook when Meta has decided
 * (https://www.twilio.com/docs/content/content-api-resources), so the
 * decision is asked for: often while a template waits, rarely afterwards,
 * because Meta may still pause or disable it.
 */
const crypto = require('node:crypto');
const { T } = require('../store/schema');
const { acquireLease } = require('../store/coordination');
const { MessageGateError } = require('../utils/errors');
const { templateContent } = require('../adapters/twilio-content');
const { twilioKey, remoteOf, changeApproval } = require('./approvals');

const MINUTE = 60_000;
/** How long an answer of Twilio is good for. Other statuses are final and are not asked for again. */
const CHECK_AFTER_MS = Object.freeze({
  PENDING: 5 * MINUTE,
  APPROVED: 6 * 60 * MINUTE,
  PAUSED: 60 * MINUTE,
});
const CHECKS_PER_ROUND = 20;
const LEASE_MS = 50_000;

/**
 * Errors of a send that say something about the template
 * (https://www.twilio.com/docs/api/errors): rejected, paused, disabled, and
 * the Content resource does not exist any more.
 */
const STATUS_FROM_ERROR = Object.freeze({
  TWILIO_63040: 'REJECTED',
  TWILIO_63041: 'PAUSED',
  TWILIO_63042: 'DISABLED',
  TWILIO_21655: 'DELETED',
});

/** Meta presets the text of a one-time code message; this is its English wording, for the preview. */
const authContent = (type) => ({
  body: `{{1}} is your verification code.${
    type.add_security_recommendation ? ' For your security, do not share this code.' : ''
  }`,
  ...(Number(type.code_expiration_minutes) > 0
    ? { footer: `This code expires in ${Number(type.code_expiration_minutes)} minutes.` }
    : {}),
  otp: { type: 'COPY_CODE' },
});

/**
 * @param {import('./context').CoreContext} ctx
 * @param {{accounts: object, templates: object, attachments: object}} deps
 */
function createTwilioTemplates(ctx, deps) {
  /** Arguments every adapter call shares. */
  const call = (config) => ({ config, settings: ctx.config.providers.twilio || {}, fetchImpl: ctx.fetchImpl });
  /** "unsubmitted" is Twilio's word for the moment between our request and Meta's queue. */
  const submitted = (status) => (!status || status === 'DRAFT' ? 'PENDING' : status);

  /**
   * Stores what Twilio said and tells the app when the status changed.
   *
   * @param {object} row - Template row.
   * @param {string} key - From `twilioKey`.
   * @param {string} sid - Content resource the answer is about.
   * @param {{status: string|null, reason: string|null}} answer - `status` null: keep it, only note the time.
   * @returns {Promise<boolean>} The template still uses this resource.
   */
  async function store(row, key, sid, { status, reason }) {
    const result = await changeApproval(ctx, row.id, key, (entry) => {
      if (entry?.id !== sid) return null;
      const next = status === 'DRAFT' ? entry.status : status || entry.status;
      return {
        ...entry,
        status: next,
        // Meta's own reason is worth more than the code of a failed message.
        reason: reason || (next === entry.status ? entry.reason : null),
        checkedAt: ctx.now(),
      };
    });
    if (result && result.before.status !== result.after.status)
      ctx.emit('messagegate.template.status-changed', {
        name: row.key,
        language: row.language,
        status: result.after.status,
        provider: 'twilio',
        at: ctx.now(),
      });
    return Boolean(result);
  }

  /**
   * Public address of the header file; Twilio and Meta download it.
   *
   * @param {object|undefined} header
   * @returns {Promise<string|null>}
   * @throws {MessageGateError} CONFIG_INVALID, ATTACHMENT_*
   */
  async function headerUrl(header) {
    if (!header || header.format === 'TEXT') return null;
    if (!header.fileId) throw new MessageGateError('CONFIG_INVALID', undefined, { field: 'content.header.fileId' });
    const file = await deps.attachments.resolve({ fileId: header.fileId });
    if (file.kind !== header.format.toLowerCase())
      throw new MessageGateError('ATTACHMENT_TYPE_MISMATCH', undefined, { field: 'content.header.fileId' });
    return file.url;
  }

  /**
   * Links an authentication template made in the Twilio Console, or creates
   * its local copy.
   *
   * @param {{sid: string, name: string, language: string, types: object, status: string|null, reason: string|null}} item
   * @param {object} account
   * @param {string} key
   * @returns {Promise<'linked'|'imported'|null>}
   */
  async function adoptAuthentication(item, account, key) {
    const type = item.types['whatsapp/authentication'];
    if (!type || !item.status || item.status === 'DRAFT') return null;
    const { row, created } = await deps.templates.ensureAuthentication({
      key: item.name,
      language: item.language,
      content: authContent(type),
      accountId: account.id,
    });
    if (!row) return null;
    const [code] = deps.templates.toDto(row).variables;
    await changeApproval(ctx, row.id, key, (entry) => {
      // Two copies of one name at Twilio: the one that can be sent wins.
      if (entry && entry.id !== item.sid && entry.status === 'APPROVED') return null;
      const now = ctx.now();
      return {
        id: item.sid,
        status: item.status,
        reason: item.reason,
        order: [`#${code.name}`],
        mediaBase: null,
        at: now,
        checkedAt: now,
      };
    });
    return created ? 'imported' : 'linked';
  }

  return {
    /**
     * Creates the template at Twilio and hands it in for Meta's review.
     *
     * @param {string} documentId
     * @param {object} account - Twilio WhatsApp account row.
     * @returns {Promise<object>} Template DTO
     * @throws {MessageGateError} NOT_FOUND, CONFIG_INVALID, AUTH_TEMPLATE_FROM_META, PROVIDER_ERROR, STATE_CHANGED
     * @sideeffect Creates a Content resource and an approval request at Twilio.
     */
    async submit(documentId, account) {
      const row = await deps.templates.getRow(documentId);
      if (row?.channel !== 'whatsapp') throw new MessageGateError('NOT_FOUND');
      if (row.category === 'AUTHENTICATION')
        throw new MessageGateError('AUTH_TEMPLATE_FROM_META', undefined, { field: 'category' });
      const dto = deps.templates.toDto(row);
      const config = deps.accounts.configOf(account);
      const adapter = ctx.adapter('twilio');
      const { types, variables, order, mediaBase } = templateContent(dto, await headerUrl(dto.content.header));
      const created = await adapter.createContent({
        ...call(config),
        content: {
          friendlyName: `${dto.key}_${dto.language}_v${dto.version}`.slice(0, 64),
          language: dto.language,
          variables,
          types,
        },
      });
      if (!created.ok) throw new MessageGateError('PROVIDER_ERROR', undefined, { reason: created.code });
      const review = await adapter.submitForReview({
        ...call(config),
        sid: created.sid,
        // WhatsApp keeps a used name reserved, so a second attempt needs a new one.
        name: `${dto.key}_v${dto.version}_${crypto.randomBytes(3).toString('hex')}`,
        category: dto.category,
      });
      const now = ctx.now();
      const saved =
        review.ok &&
        (await changeApproval(ctx, row.id, twilioKey(config.accountSid), (_entry, current) =>
          // Somebody edited the template meanwhile: this review is for the old text.
          Number(current.version) === dto.version
            ? {
                id: created.sid,
                status: submitted(review.status),
                reason: review.reason,
                order,
                mediaBase,
                at: now,
                checkedAt: now,
              }
            : null
        ));
      if (!saved) {
        await adapter.deleteContent({ ...call(config), sid: created.sid }).catch(() => {});
        if (!review.ok) throw new MessageGateError('PROVIDER_ERROR', undefined, { reason: review.code });
        throw new MessageGateError('STATE_CHANGED');
      }
      return deps.templates.toDto(await deps.templates.getRow(documentId));
    },

    /**
     * Reads every template of a Twilio account: updates the ones handed in
     * here and takes over authentication templates from the Twilio Console.
     *
     * @param {object} account - Twilio WhatsApp account row.
     * @returns {Promise<{updated: number, unknown: number, imported: number}>}
     * @throws {MessageGateError} PROVIDER_ERROR
     */
    async sync(account) {
      const started = ctx.now();
      const config = deps.accounts.configOf(account);
      const key = twilioKey(config.accountSid);
      const remote = await ctx.adapter('twilio').listContents(call(config));
      if (!remote.ok) throw new MessageGateError('PROVIDER_ERROR', undefined, { reason: remote.code });
      const known = new Map();
      for (const row of await ctx.knex(T.templates).whereNotNull('approvals')) {
        const entry = remoteOf(row)[key];
        if (entry) known.set(entry.id, { row, entry });
      }
      const result = { updated: 0, unknown: 0, imported: 0 };
      for (const item of remote.items) {
        const own = known.get(item.sid);
        known.delete(item.sid);
        if (own) result.updated += (await store(own.row, key, item.sid, item)) ? 1 : 0;
        else {
          const adopted = await adoptAuthentication(item, account, key);
          if (adopted === 'imported') result.imported += 1;
          else if (adopted) result.updated += 1;
          else result.unknown += 1;
        }
      }
      // Missing in a list that was read to its end means deleted at Twilio.
      for (const [sid, { row, entry }] of known)
        if (remote.complete && entry.at < started) await store(row, key, sid, { status: 'DELETED', reason: null });
      return result;
    },

    /**
     * Asks Twilio for decisions that are due. One process at a time.
     *
     * @returns {Promise<number|null>} Templates asked for, or null when another process does it.
     */
    async poll() {
      const now = ctx.now();
      const waiting = [];
      for (const row of await ctx.knex(T.templates).whereNotNull('approvals'))
        for (const [key, entry] of Object.entries(remoteOf(row))) {
          const after = CHECK_AFTER_MS[entry.status];
          if (after && entry.checkedAt + after <= now) waiting.push({ row, key, entry });
        }
      if (!waiting.length) return 0;
      if (!(await acquireLease(ctx.knex, 'twilio-approvals', ctx.nodeId.slice(0, 64), LEASE_MS, now))) return null;
      const configs = new Map();
      for (const account of await ctx.knex(T.accounts).where({ provider: 'twilio', channel: 'whatsapp' })) {
        const config = deps.accounts.configOf(account);
        if (config.accountSid) configs.set(twilioKey(config.accountSid), config);
      }
      const due = waiting
        .filter(({ key }) => configs.has(key))
        .sort((a, b) => a.entry.checkedAt - b.entry.checkedAt)
        .slice(0, CHECKS_PER_ROUND);
      for (const { row, key, entry } of due) {
        const answer = await ctx.adapter('twilio').reviewStatus({ ...call(configs.get(key)), sid: entry.id });
        const gone = answer.gone ? { status: 'DELETED', reason: null } : answer;
        await store(row, key, entry.id, gone);
      }
      return due.length;
    },

    /**
     * Learns from a refused or failed message that Meta stopped the template
     * at the account that sent it. Copies at other accounts are separate.
     *
     * @param {object} message - Message row, with the account that sent it.
     * @param {string} code
     * @param {object|null} payload - What was sent.
     * @returns {Promise<void>}
     */
    async learn(message, code, payload) {
      const status = STATUS_FROM_ERROR[code];
      if (!status || message.channel !== 'whatsapp' || !message.template_id || !message.account_id) return;
      const account = await deps.accounts.getRowById(message.account_id);
      if (account?.provider !== 'twilio') return;
      const { accountSid } = deps.accounts.configOf(account);
      const contentSid = payload?.twilio?.[accountSid]?.contentSid;
      const row = contentSid && (await ctx.knex(T.templates).where('id', message.template_id).first());
      if (row && remoteOf(row)[twilioKey(accountSid)]?.id === contentSid)
        await store(row, twilioKey(accountSid), contentSid, { status, reason: code });
    },
  };
}

module.exports = { createTwilioTemplates, CHECK_AFTER_MS };
