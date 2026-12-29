'use strict';

/**
 * Templates, accounts and settings described in code.
 *
 * The calls are made for the start of an app: they can run every time and in
 * several processes at once, and change nothing when the database already has
 * what is described. An unchanged template therefore keeps its approval.
 */
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { setTimeout: sleep } = require('node:timers/promises');
const { z } = require('zod');
const { acquireLease, releaseLease } = require('../store/coordination');
const { MessageGateError, isMessageGateError } = require('../utils/errors');
const { checkUrl } = require('../utils/url-guard');
const { SENDABLE, twilioKey, statusAt } = require('./approvals');
const { withDefaults } = require('./settings');

/**
 * A process that dies during its start blocks the next one only for this
 * long; a running one renews its lease as often as it needs.
 */
const LEASE_MS = 20_000;
const RENEW_MS = 5_000;
const WAIT_MS = 250;
/** Handing in a template can take several requests to a provider. */
const GIVE_UP_MS = 180_000;

const templateOptions = z.object({
  submit: z.union([z.boolean(), z.array(z.string().min(1).max(32)).min(1).max(20)]).default(false),
  overwrite: z.boolean().default(true),
});
/** A provider has the template and either accepted it or still decides. */
const HANDED_IN = [...SENDABLE, 'PENDING', 'IN_APPEAL'];
const accountOptions = z.object({ test: z.boolean().default(true) });

/**
 * Splits the options from a definition, which the core checks itself.
 *
 * @param {import('zod').ZodObject<any>} schema
 * @param {object} input
 * @returns {{options: object, definition: object}}
 * @throws {MessageGateError} INVALID_REQUEST
 */
function split(schema, input) {
  const definition = { ...(input && typeof input === 'object' ? input : {}) };
  const given = {};
  for (const name of Object.keys(schema.shape)) {
    if (definition[name] !== undefined) given[name] = definition[name];
    delete definition[name];
  }
  const parsed = schema.safeParse(given);
  if (!parsed.success)
    throw new MessageGateError('INVALID_REQUEST', undefined, { field: String(parsed.error.issues[0].path[0] ?? '') });
  return { options: parsed.data, definition };
}

/**
 * @param {import('./context').CoreContext} ctx
 * @param {{settings: object, accounts: object, templates: object, compositions: object, submitTemplate: Function}} deps
 */
function createAsCode(ctx, deps) {
  /**
   * Runs `fn` in one process at a time per key; the others wait.
   *
   * @template R
   * @param {string} key
   * @param {() => Promise<R>} fn
   * @returns {Promise<R>}
   * @throws {MessageGateError} STATE_CHANGED (another process did not finish in time)
   */
  async function exclusive(key, fn) {
    const name = `define:${key}`.slice(0, 191);
    const holder = crypto.randomUUID();
    for (let waited = 0; !(await acquireLease(ctx.knex, name, holder, LEASE_MS, ctx.now())); waited += WAIT_MS) {
      if (waited >= GIVE_UP_MS) throw new MessageGateError('STATE_CHANGED');
      await sleep(WAIT_MS);
    }
    let renewal = null;
    const timer = setInterval(() => {
      // A missed renewal is made up for by the next one.
      renewal = acquireLease(ctx.knex, name, holder, LEASE_MS, ctx.now()).catch(() => {});
    }, RENEW_MS);
    timer.unref();
    try {
      return await fn();
    } finally {
      clearInterval(timer);
      // One that is still running would take the lease again after its release.
      await renewal;
      await releaseLease(ctx.knex, name, holder);
    }
  }

  /**
   * Accounts whose provider does not know this template yet: one Meta account
   * and one per Twilio login for WhatsApp, one RCS account for a card. A
   * rejected, paused or deleted template is not handed in again: that takes
   * a change of its text or a decision by a person.
   *
   * @param {object} row - Template row.
   * @param {string[]|null} only - Account ids to choose from.
   * @returns {Promise<object[]>} Account rows in send order.
   */
  async function missing(row, only) {
    const accounts = (await deps.accounts.forChannel(row.channel)).filter((a) => !only || only.includes(a.document_id));
    if (row.channel === 'rcs')
      return row.approval_status === 'DRAFT' ? accounts.filter((a) => a.provider === 'twilio').slice(0, 1) : [];
    if (row.channel !== 'whatsapp') return [];
    const seen = new Set();
    return accounts.filter((account) => {
      const config = deps.accounts.configOf(account);
      const owner = account.provider === 'meta' ? 'meta' : twilioKey(config.accountSid);
      if (seen.has(owner) || statusAt(row, account, config) !== 'DRAFT') return false;
      seen.add(owner);
      return true;
    });
  }

  /**
   * Hands a template to every provider that does not know it yet. A refusal
   * is part of the result, so one provider never keeps an app from starting.
   *
   * @param {string} documentId
   * @param {string[]|null} [only] - Account ids to choose from.
   * @returns {Promise<Array<{channel: string, accountId: string, ok: boolean, code: string|null, reason: string|null}>>}
   * @throws {MessageGateError} NOT_FOUND
   * @sideeffect Creates templates at Meta and Twilio.
   */
  async function submitMissing(documentId, only = null) {
    const row = await deps.templates.getRow(documentId);
    if (!row) throw new MessageGateError('NOT_FOUND');
    const results = [];
    for (const account of await missing(row, only)) {
      const result = { channel: row.channel, accountId: account.document_id, ok: true, code: null, reason: null };
      try {
        await deps.submitTemplate(documentId, account.document_id);
      } catch (error) {
        if (!isMessageGateError(error)) throw error;
        Object.assign(result, { ok: false, code: error.code, reason: error.details?.reason || null });
        ctx.log.warn(
          `[magic-messagegate] template ${row.key} (${row.language}) was not submitted: ${result.reason || result.code}`
        );
      }
      results.push(result);
    }
    return results;
  }

  /** Accounts the code of this process made the default, by channel. */
  const defaults = new Map();

  /**
   * Two defaults on one channel would take turns at every start.
   *
   * @param {object} account - DTO of an account defined with `isDefault: true`.
   */
  function noteDefault({ id, channel }) {
    if (defaults.has(channel) && defaults.get(channel) !== id)
      ctx.log.warn(`[magic-messagegate] the code makes two ${channel} accounts the default; the last one stays it`);
    defaults.set(channel, id);
  }

  /**
   * @param {string} documentId - Template.
   * @param {string} accountId
   * @returns {Promise<boolean>} Whether the provider of a WhatsApp account has the template already.
   */
  async function handedIn(documentId, accountId) {
    const row = await deps.templates.getRow(documentId);
    const account = await deps.accounts.getRow(accountId);
    if (row?.channel !== 'whatsapp' || account?.channel !== 'whatsapp') return false;
    return HANDED_IN.includes(statusAt(row, account, deps.accounts.configOf(account)));
  }

  const api = {
    /**
     * Hands in a template: wherever it is still missing, or to the provider
     * of one account, also again after a rejection. A provider that approved
     * it or still decides is left alone, because it would start over.
     *
     * @param {string} documentId
     * @param {string} [accountId]
     * @returns {Promise<{template: object, submissions: object[]}>}
     * @throws {MessageGateError} NOT_FOUND, and with an account NO_ACCOUNT, PROVIDER_ERROR, STATE_CHANGED
     * @sideeffect Creates templates at Meta and Twilio.
     */
    async submit(documentId, accountId) {
      let submissions;
      if (accountId && (await handedIn(documentId, accountId))) submissions = [];
      else if (accountId) {
        const { channel } = await deps.submitTemplate(documentId, accountId);
        submissions = [{ channel, accountId, ok: true, code: null, reason: null }];
      } else submissions = await submitMissing(documentId);
      return { template: deps.templates.toDto(await deps.templates.getRow(documentId)), submissions };
    },

    /**
     * Creates or changes the template for all channels with this key and
     * language.
     *
     * @param {object} input - As for a message for all channels, plus
     *   `submit` (hand it in where it is still missing: `true` or a list of
     *   account ids) and `overwrite` (`false` keeps what admins changed).
     * @returns {Promise<{change: 'created'|'updated'|'unchanged', template: object, submissions: object[]}>}
     * @throws {MessageGateError} CONFIG_INVALID, INVALID_REQUEST, STATE_CHANGED
     * @sideeffect Writes templates; with `submit` creates them at Meta and Twilio.
     */
    async defineTemplate(input) {
      const { options, definition } = split(templateOptions, input);
      if (Array.isArray(options.submit))
        for (const id of options.submit)
          if (!(await deps.accounts.getRow(id)))
            throw new MessageGateError('INVALID_REQUEST', undefined, { field: 'submit' });
      return exclusive(`template:${definition.key}:${definition.language}`, async () => {
        const { change, template } = await deps.compositions.define(definition, options);
        const submissions = [];
        if (options.submit && template.isActive) {
          const only = Array.isArray(options.submit) ? options.submit : null;
          for (const own of Object.values(template.templates))
            if (own?.linked && own.isActive) submissions.push(...(await submitMissing(own.id, only)));
        }
        return {
          change,
          template: submissions.length ? await deps.compositions.get(template.id) : template,
          submissions,
        };
      });
    },

    /**
     * Connects an account or changes it. The account is found by channel,
     * provider and name.
     *
     * @param {object} input - As for a new account, plus `test` (default true):
     *   test a new, changed or failing account, or one whose provider does not
     *   have the current webhook address, which also registers the webhook.
     * @returns {Promise<{change: 'created'|'updated'|'unchanged', account: object, test: object|null}>} The account without secrets.
     * @throws {MessageGateError} CONFIG_INVALID, INVALID_REQUEST, STATE_CHANGED
     * @sideeffect Writes the account; the test calls the provider.
     */
    async defineAccount(input) {
      const { options, definition } = split(accountOptions, input);
      const { channel, provider, name } = definition;
      return exclusive(`account:${channel}:${provider}:${String(name).trim()}`, async () => {
        const { change, account } = await deps.accounts.define(definition);
        if (definition.isDefault) noteDefault(account);
        const working = async () => deps.accounts.webhookReady(await deps.accounts.getRow(account.id));
        if (!options.test || !account.isActive || (account.health.status === 'ok' && (await working())))
          return { change, account, test: null };
        const test = await deps.accounts.testConnection(account.id);
        if (!test.ok)
          ctx.log.warn(`[magic-messagegate] the connection test of an account (${provider}) failed: ${test.code}`);
        else if (!(await working()))
          ctx.log.warn(
            `[magic-messagegate] the webhook of an account (${provider}) was not registered; the next start tries again`
          );
        return { change, account: deps.accounts.toDto(await deps.accounts.getRow(account.id)), test };
      });
    },

    /**
     * Saves settings after the checks the admin gets too.
     *
     * @param {object} settings - Complete settings.
     * @param {number} revision
     * @returns {Promise<{value: object, revision: number}>}
     * @throws {MessageGateError} CONFIG_INVALID, WEBHOOK_URL_INVALID, STATE_CHANGED
     */
    async saveSettings(settings, revision) {
      const url = settings?.outgoingWebhook?.url;
      if (url && !ctx.config.outgoingWebhooks.allowPrivateHosts && !checkUrl(url).ok)
        throw new MessageGateError('WEBHOOK_URL_INVALID', undefined, { field: 'outgoingWebhook.url' });
      return deps.settings.save(settings, revision);
    },

    /**
     * Changes the named settings and leaves all others. Groups such as
     * `routing` are merged, lists are replaced.
     *
     * @param {object} patch
     * @returns {Promise<object>} All settings.
     * @throws {MessageGateError} CONFIG_INVALID, WEBHOOK_URL_INVALID, STATE_CHANGED
     */
    async updateSettings(patch) {
      const group = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
      if (!group(patch)) throw new MessageGateError('INVALID_REQUEST', undefined, { field: 'settings' });
      for (let i = 0; ; i += 1) {
        const { value, revision } = await deps.settings.getWithRevision();
        const next = { ...value };
        for (const [key, item] of Object.entries(patch))
          next[key] = group(item) && group(value[key]) ? { ...value[key], ...item } : item;
        // Compared in the form that is stored. Nothing to save: an installation
        // without saved settings keeps following the defaults.
        const checked = deps.settings.schema.safeParse(withDefaults(next));
        if (checked.success && isDeepStrictEqual(checked.data, value)) return value;
        try {
          return (await api.saveSettings(next, revision)).value;
        } catch (error) {
          if (error?.code !== 'STATE_CHANGED' || i >= 4) throw error;
        }
      }
    },
  };
  return api;
}

module.exports = { createAsCode };
