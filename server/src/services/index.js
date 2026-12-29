'use strict';

/**
 * Strapi services. They are thin wrappers around the core, so other plugins
 * and app code can use the public API:
 *
 *   strapi.plugin('magic-messagegate').service('messages').send({ … })
 */
const { createCore } = require('../core');
const { createFiles } = require('./files');
const { SANDBOX_NUMBERS } = require('../testing/numbers');
const { MessageGateError } = require('../utils/errors');

const PLUGIN = 'magic-messagegate';
/** @type {WeakMap<object, object>} */
const cores = new WeakMap();

/**
 * Builds (once per Strapi instance) the core bound to Strapi's database.
 *
 * @param {object} strapi
 * @returns {object}
 */
function coreFor(strapi) {
  if (!cores.has(strapi)) {
    const config = strapi.config.get(`plugin::${PLUGIN}`) || {};
    let magicMail;
    try {
      magicMail = strapi.plugin('magic-mail')?.service('email-router') || null;
    } catch {
      magicMail = null;
    }
    cores.set(
      strapi,
      createCore({
        knex: strapi.db.connection,
        config,
        log: strapi.log,
        emit: (name, payload) => {
          try {
            strapi.eventHub?.emit(name, payload);
          } catch {
            // listeners must never break sending
          }
        },
        publicUrl: config.publicUrl || strapi.config.get('server.url') || '',
        restPrefix: strapi.config.get('api.rest.prefix', '/api'),
        magicMail,
        files: strapi.db?.query ? createFiles(strapi) : null,
      })
    );
  }
  return cores.get(strapi);
}

/**
 * @template R
 * @param {R|null|undefined} row
 * @returns {R}
 * @throws {MessageGateError} NOT_FOUND
 */
function found(row) {
  if (!row) throw new MessageGateError('NOT_FOUND');
  return row;
}

module.exports = {
  core: ({ strapi }) => ({
    /** @returns {object} The MessageGate core. */
    get: () => coreFor(strapi),
  }),

  messages: ({ strapi }) => ({
    /**
     * Queues a message. See AGENTS.md for the full contract.
     *
     * @param {object} input
     * @param {{source?: string, dryRun?: boolean}} [options] - `dryRun: true` plans without sending (see `preview`).
     * @returns {Promise<{id: string|null, status: string, channel: string, duplicate: boolean}|object>}
     */
    send: (input, options) => coreFor(strapi).sender.send(input, { source: 'service', ...options }),
    /**
     * Dry run: route, account, rendered payload (phone masked) and errors, without sending or cost.
     *
     * @param {object} input
     * @returns {Promise<object>}
     */
    preview: (input) => coreFor(strapi).sender.preview(input),
    /**
     * Answers an inbound message on its channel and account.
     *
     * @param {string} inboundId
     * @param {object} input - `text` | `template` + `variables`, `buttons`, `attachment`, `idempotencyKey`
     * @param {{dryRun?: boolean}} [options]
     * @returns {Promise<object>}
     */
    reply: (inboundId, input, options) => coreFor(strapi).reply(inboundId, input, { source: 'reply', ...options }),
    /**
     * One message: recipient, sent text, timeline and the replies to it.
     *
     * @param {string} id
     * @param {{revealPhone?: boolean, withReplies?: boolean}} [options] - `revealPhone: true` adds full numbers.
     */
    get: (id, options) => coreFor(strapi).messageLog.get(id, options),
    /**
     * Message log, newest first, with sent text and reply count.
     *
     * @param {object} [query] - `page`, `pageSize`, `status`, `channel`, `templateKey`, `contactId`, `phone`, `replied`, `from`, `to`
     * @param {{revealPhone?: boolean}} [options]
     */
    list: (query, options) => coreFor(strapi).messageLog.list(query, options),
    /** @param {string} id @param {{confirmDuplicateRisk?: boolean}} [options] */
    retry: (id, options) => coreFor(strapi).outbox.retry(id, options),
    /** @param {string} id */
    cancel: (id) => coreFor(strapi).outbox.discard(id),
    /**
     * Closes an `uncertain` message as sent, for example after a look into the provider's console.
     *
     * @param {string} id
     */
    markSent: (id) => coreFor(strapi).outbox.markSent(id),
  }),

  contacts: ({ strapi }) => ({
    /**
     * @param {string} phone
     * @param {{userId?: number, locale?: string}} [extra]
     */
    async upsert(phone, extra = {}) {
      const core = coreFor(strapi);
      const settings = await core.settings.get();
      const { row } = await core.contacts.upsertByPhone(phone, { ...extra, country: settings.defaultCountry });
      return core.contacts.dto(row);
    },
    /**
     * @param {string} contactId
     * @returns {Promise<object>} Contact with consents and blocks, phone masked.
     * @throws {MessageGateError} NOT_FOUND
     */
    async get(contactId) {
      const core = coreFor(strapi);
      return core.contacts.dto(found(await core.contacts.getRow(contactId)));
    },
    /**
     * Contacts, newest first; `phone` finds one exact number.
     *
     * @param {{page?: number, pageSize?: number, phone?: string}} [query]
     * @returns {Promise<{results: object[], pagination: object}>}
     */
    async list(query = {}) {
      const core = coreFor(strapi);
      return core.contacts.list({ ...query, country: (await core.settings.get()).defaultCountry });
    },
    /**
     * Lifts the block of a channel, for example after a wrong number was corrected.
     *
     * @param {string} contactId
     * @param {'whatsapp'|'rcs'|'telegram'|'sms'} channel
     * @returns {Promise<object>} Contact
     * @throws {MessageGateError} NOT_FOUND
     */
    async unblock(contactId, channel) {
      const core = coreFor(strapi);
      const row = found(await core.contacts.getRow(contactId));
      await core.contacts.unsuppress(row.id, channel);
      // Clearing the WhatsApp block also forgets the learned "not on WhatsApp".
      if (channel === 'whatsapp') await core.contacts.setWhatsappReachability(row.id, 'unknown');
      return core.contacts.dto(await core.contacts.getRowById(row.id));
    },
    /**
     * Everything stored about a person (GDPR access), with full number and texts.
     *
     * @param {string} contactId
     * @throws {MessageGateError} NOT_FOUND
     */
    async export(contactId) {
      const core = coreFor(strapi);
      found(await core.contacts.getRow(contactId));
      return core.exportContact(contactId);
    },
    /**
     * Deletes a person with messages and files (GDPR erasure). Cannot be undone.
     *
     * @param {string} contactId
     * @returns {Promise<void>}
     * @throws {MessageGateError} NOT_FOUND
     */
    erase: (contactId) => coreFor(strapi).eraseContact(contactId),
    /**
     * @param {string} contactId
     * @param {'whatsapp'|'telegram'|'sms'} channel
     * @param {string} [source]
     */
    async grantConsent(contactId, channel, source = 'api') {
      const core = coreFor(strapi);
      const row = found(await core.contacts.getRow(contactId));
      await core.contacts.setConsent(row.id, channel, 'granted', source);
    },
    /**
     * @param {string} contactId
     * @param {'whatsapp'|'telegram'|'sms'} channel
     * @param {string} [source]
     */
    async revokeConsent(contactId, channel, source = 'api') {
      const core = coreFor(strapi);
      const row = found(await core.contacts.getRow(contactId));
      await core.contacts.setConsent(row.id, channel, 'revoked', source);
    },
  }),

  telegram: ({ strapi }) => ({
    /**
     * Creates a one-time deep link that binds a Telegram chat to a contact.
     *
     * @param {string} contactId
     * @param {string} [accountId] - Telegram account; the default account when omitted.
     * @returns {Promise<{url: string|null, token: string, expiresInMinutes: number}>}
     */
    async createLink(contactId, accountId) {
      const core = coreFor(strapi);
      const row = found(await core.contacts.getRow(contactId));
      const token = await core.contacts.createLinkToken(row.id);
      const account = accountId
        ? await core.accounts.getRow(accountId)
        : (await core.accounts.forChannel('telegram'))[0];
      const username = account ? core.accounts.configOf(account).botUsername : null;
      return { url: username ? `https://t.me/${username}?start=${token}` : null, token, expiresInMinutes: 30 };
    },
  }),

  lookup: ({ strapi }) => ({
    /**
     * Number check: free format check; `remote` (Twilio line type, default on
     * when configured), `hlr` (seven.io HLR, paid), `rcs` (learned RCS capability).
     *
     * @param {string} phone
     * @param {{remote?: boolean, hlr?: boolean, rcs?: boolean}} [options]
     */
    check: (phone, options) => coreFor(strapi).lookup.check(phone, options),
    /**
     * What is known about a number without any paid call.
     *
     * @param {string} phone
     * @returns {Promise<{valid: boolean, e164: string|null, type: string|null, active: boolean|null, whatsapp: string, rcs: string, telegramLinked: boolean, checkedAt: number|null}>}
     */
    capabilities: (phone) => coreFor(strapi).lookup.capabilities(phone),
    /** @returns {Promise<object>} Paid checks used this month and the monthly budget. */
    budget: () => coreFor(strapi).lookup.budgetStatus(),
  }),

  templates: ({ strapi }) => ({
    /**
     * Describes a template for all channels in code: creates it, changes it
     * where it differs, and leaves it alone when nothing changed. Made for
     * `bootstrap`, also with several processes. See AGENTS.md "Set up from code".
     *
     * @param {object} input - `key`, `language`, `name`, `channels`, `message`, `variables?`, `category?`,
     *   `submit?` (hand it in for approval where it is missing), `overwrite?` (false keeps changes made in the admin)
     * @returns {Promise<{change: 'created'|'updated'|'unchanged', template: object, submissions: object[]}>}
     * @throws {MessageGateError} CONFIG_INVALID, INVALID_REQUEST, STATE_CHANGED
     */
    define: (input) => coreFor(strapi).asCode.defineTemplate(input),
    /**
     * Templates per channel with their approval.
     *
     * @param {{channel?: string, status?: string, search?: string}} [filters]
     * @returns {Promise<object[]>}
     */
    list: (filters) => coreFor(strapi).templates.list(filters),
    /**
     * @param {string} id
     * @returns {Promise<object>}
     * @throws {MessageGateError} NOT_FOUND
     */
    async get(id) {
      const { templates } = coreFor(strapi);
      return templates.toDto(found(await templates.getRow(id)));
    },
    /**
     * Creates a template for one channel, with everything that channel offers.
     *
     * @param {object} input - `key`, `channel`, `language`, `name`, `content`, `variables?`, `category?`
     * @returns {Promise<object>} Template
     * @throws {MessageGateError} CONFIG_INVALID
     */
    create: (input) => coreFor(strapi).templates.create(input),
    /**
     * Changes a template of one channel. A template that belongs to a
     * template for all channels becomes independent of it.
     *
     * @param {string} id
     * @param {object} patch
     * @returns {Promise<object>} Template
     * @throws {MessageGateError} NOT_FOUND, CONFIG_INVALID, STATE_CHANGED
     */
    update: (id, patch) => coreFor(strapi).templates.update(id, patch),
    /** @param {string} id @returns {Promise<void>} */
    remove: (id) => coreFor(strapi).templates.remove(id),
    /**
     * Hands a template in for approval: wherever it is still missing, or to
     * the provider of one account, also again after a rejection.
     *
     * @param {string} id
     * @param {string} [accountId]
     * @returns {Promise<{template: object, submissions: Array<{channel: string, accountId: string, ok: boolean, code: string|null, reason: string|null}>}>}
     * @throws {MessageGateError} NOT_FOUND, and with an account NO_ACCOUNT, PROVIDER_ERROR, STATE_CHANGED
     */
    submit: (id, accountId) => coreFor(strapi).asCode.submit(id, accountId),
    /**
     * Reads the templates of a WhatsApp account from Meta or Twilio.
     *
     * @param {string} accountId
     * @returns {Promise<{updated: number, unknown: number, imported: number}>}
     * @throws {MessageGateError} NO_ACCOUNT, PROVIDER_ERROR
     */
    sync: (accountId) => coreFor(strapi).syncTemplates(accountId),
    /**
     * Renders the active template without sending.
     *
     * @param {string} key
     * @param {string|undefined} language
     * @param {Record<string, unknown>} variables
     * @param {'whatsapp'|'rcs'|'telegram'|'sms'} channel
     */
    render: (key, language, variables, channel) => coreFor(strapi).templates.render(key, language, variables, channel),
  }),

  compositions: ({ strapi }) => ({
    /** @returns {Promise<object[]>} Templates for all channels, by name. */
    list: () => coreFor(strapi).compositions.list(),
    /** @param {string} id @returns {Promise<object>} */
    get: (id) => coreFor(strapi).compositions.get(id),
    /**
     * @param {object} input - As in `templates.define`, without `submit` and `overwrite`.
     * @returns {Promise<object>}
     * @throws {MessageGateError} CONFIG_INVALID (also when the key exists in this language)
     */
    create: (input) => coreFor(strapi).compositions.create(input),
    /**
     * @param {string} id
     * @param {object} input - Changes, plus the `version` they are based on.
     * @returns {Promise<object>}
     * @throws {MessageGateError} NOT_FOUND, CONFIG_INVALID, STATE_CHANGED
     */
    update: (id, input) => coreFor(strapi).compositions.update(id, input),
    /** @param {string} id @returns {Promise<void>} */
    remove: (id) => coreFor(strapi).compositions.remove(id),
  }),

  accounts: ({ strapi }) => ({
    /**
     * Describes an account in code, with credentials from the environment.
     * Found by channel, provider and name; an unchanged account is left alone.
     *
     * @param {object} input - `channel`, `provider`, `name`, `config`, `isDefault?`, `priority?`, `limits?`,
     *   `isActive?`, `loginFrom?`, `test?` (default true: test a new or changed account and register its webhook)
     * @returns {Promise<{change: 'created'|'updated'|'unchanged', account: object, test: object|null}>}
     * @throws {MessageGateError} CONFIG_INVALID, INVALID_REQUEST, STATE_CHANGED
     */
    define: (input) => coreFor(strapi).asCode.defineAccount(input),
    /** @returns {Promise<object[]>} Accounts without their secrets. */
    list: () => coreFor(strapi).accounts.list(),
    /**
     * @param {string} id
     * @returns {Promise<object>} Account without its secrets.
     * @throws {MessageGateError} NOT_FOUND
     */
    async get(id) {
      const { accounts } = coreFor(strapi);
      return accounts.toDto(found(await accounts.getRow(id)));
    },
    /** @param {object} input @returns {Promise<object>} */
    create: (input) => coreFor(strapi).accounts.create(input),
    /** @param {string} id @param {object} patch @returns {Promise<object>} */
    update: (id, patch) => coreFor(strapi).accounts.update(id, patch),
    /** @param {string} id @returns {Promise<void>} */
    remove: (id) => coreFor(strapi).accounts.remove(id),
    /**
     * Calls the provider with the stored credentials and registers the webhook.
     *
     * @param {string} id
     * @returns {Promise<{ok: boolean, code: string|null, info: object}>}
     */
    test: (id) => coreFor(strapi).accounts.testConnection(id),
  }),

  settings: ({ strapi }) => ({
    /** @returns {Promise<object>} All settings. */
    get: () => coreFor(strapi).settings.get(),
    /**
     * Changes the named settings, for example `{ routing: { defaultChain: ['whatsapp', 'sms'] } }`.
     *
     * @param {object} patch
     * @returns {Promise<object>} All settings.
     * @throws {MessageGateError} CONFIG_INVALID, WEBHOOK_URL_INVALID, STATE_CHANGED
     */
    update: (patch) => coreFor(strapi).asCode.updateSettings(patch),
  }),

  analytics: ({ strapi }) => ({
    /**
     * Numbers per channel, template and day.
     *
     * @param {{from?: number, to?: number}} [range] - Epoch ms, the last 30 days by default.
     */
    summary: (range) => coreFor(strapi).analytics.summary(range),
  }),

  inbound: ({ strapi }) => ({
    /** @param {string} id @param {{revealPhone?: boolean}} [options] */
    get: (id, options) => coreFor(strapi).inbound.get(id, options),
    /** @param {object} [query] @param {{revealPhone?: boolean}} [options] */
    list: (query, options) => coreFor(strapi).inbound.list(query, options),
    /** @param {string} id */
    markProcessed: (id) => coreFor(strapi).inbound.markProcessed(id),
    /**
     * @param {string} id
     * @param {{as?: 'buffer'|'stream'|'base64'}} [options]
     */
    getMedia: (id, options) => coreFor(strapi).inbound.getMedia(id, options),
    /**
     * @param {string} id
     * @param {{ttlSeconds?: number}} [options]
     */
    createMediaUrl: (id, options) => coreFor(strapi).inbound.createMediaUrl(id, options),
    /**
     * Subscribes to `messagegate.message.received` (emitted once across processes).
     *
     * @param {(event: object) => void|Promise<void>} handler
     * @returns {() => void} unsubscribe
     */
    onReceived(handler) {
      return strapi.eventHub.on('messagegate.message.received', handler);
    },
    /**
     * Registers a virus scanner for inbound media (per process; register it in every process).
     *
     * @param {(file: {bytes: Buffer, mime: string, size: number, filename: string, inboundId: string}) => Promise<'clean'|'infected'>} fn
     */
    onMediaScan: (fn) => coreFor(strapi).inbound.onMediaScan(fn),
  }),

  conversations: ({ strapi }) => ({
    /**
     * @param {string|{inboundId: string}} ref - contact id or `{ inboundId }`
     * @param {{limit?: number, since?: number, until?: number, includeMedia?: boolean}} [options]
     */
    history: (ref, options) => coreFor(strapi).inbound.history(ref, options),
    /**
     * Contacts that wrote, the latest activity first, with their last message.
     *
     * @param {{limit?: number, channel?: string, unread?: boolean, open?: boolean, phone?: string}} [query]
     * @param {{revealPhone?: boolean}} [options] - Full phone numbers instead of masked ones.
     */
    list: (query, options) => coreFor(strapi).inbound.conversations(query, options),
    /**
     * Marks the messages of a contact as done.
     *
     * @param {string} contactId
     * @param {number} [upTo] - Newest `receivedAt` that was handled, now by default; later messages stay open.
     * @returns {Promise<{processed: number}>}
     * @throws {MessageGateError} NOT_FOUND
     */
    async markProcessed(contactId, upTo) {
      const core = coreFor(strapi);
      const row = found(await core.contacts.getRow(contactId));
      return core.inbound.markConversationProcessed(row.id, upTo ?? core.ctx.now());
    },
  }),

  sandbox: ({ strapi }) => ({
    /** Magic test numbers (see AGENTS.md "Sandbox"). */
    numbers: SANDBOX_NUMBERS,
    /** @returns {boolean} */
    enabled: () => coreFor(strapi).ctx.config.providers.mode === 'sandbox',
    /** @param {object} input */
    simulateInbound: (input) => coreFor(strapi).simulateInbound(input),
    /**
     * Runs worker rounds until nothing is due (tests).
     *
     * @param {{maxRounds?: number}} [options]
     */
    async drain({ maxRounds = 20 } = {}) {
      const core = coreFor(strapi);
      if (core.ctx.config.providers.mode !== 'sandbox')
        throw Object.assign(new Error('SANDBOX_ONLY'), { code: 'SANDBOX_ONLY' });
      for (let i = 0; i < maxRounds; i += 1) {
        const { claimed } = await core.outbox.tick();
        const media = await core.inbound.mediaTick();
        if (!claimed && !media.length) return i;
      }
      return maxRounds;
    },
  }),
};

module.exports.coreFor = coreFor;
