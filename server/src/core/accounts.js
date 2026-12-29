'use strict';

/**
 * Channel accounts: one WhatsApp number, Telegram bot or SMS provider login
 * each. Secrets are stored encrypted (AES-256-GCM, purpose `account-config`)
 * and never leave the server; DTOs only show which secrets are set.
 */
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { z } = require('zod');
const { T } = require('../store/schema');
const { PROVIDERS_BY_CHANNEL } = require('../adapters');
const { seal, tryOpen, randomToken } = require('../utils/crypto');
const { MessageGateError } = require('../utils/errors');
const { checkUrl } = require('../utils/url-guard');
const { acquireLease, releaseLease } = require('../store/coordination');
const { newId, parseJson } = require('./context');

const PURPOSE = 'account-config';

/** seven.io event types MessageGate registers on "Test connection". */
const SEVEN_HOOK_EVENTS = ['dlr', 'sms_mo'];

/** Embedded Signup result events that create an account (Meta session events). */
const SIGNUP_EVENTS = ['FINISH', 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING'];

const embeddedSignupSchema = z
  .object({
    code: z.string().trim().min(10).max(2048),
    event: z.enum(SIGNUP_EVENTS),
    wabaId: z.string().regex(/^\d{5,25}$/),
    phoneNumberId: z.string().regex(/^\d{5,25}$/),
    businessId: z
      .string()
      .regex(/^\d{5,25}$/)
      .optional(),
    name: z.string().trim().min(1).max(120),
    isDefault: z.boolean().default(false),
  })
  .strict();
const secret = (max = 512) => z.string().trim().min(8).max(max);

/** Config schema per provider; `secretKeys` lists values that are masked. */
const PROVIDER_CONFIG = Object.freeze({
  meta: {
    schema: z
      .object({
        accessToken: secret(1024),
        phoneNumberId: z.string().regex(/^\d{5,25}$/),
        wabaId: z.string().regex(/^\d{5,25}$/),
        appSecret: secret(256),
        verifyToken: z
          .string()
          .regex(/^[A-Za-z0-9_-]{16,128}$/)
          .optional(),
        graphVersion: z
          .string()
          .regex(/^v\d{1,3}\.\d$/)
          .optional(),
        // Set by Embedded Signup: how the number was connected.
        onboarding: z.enum(['manual', 'embedded']).optional(),
        coexistence: z.boolean().optional(),
        businessId: z
          .string()
          .regex(/^\d{5,25}$/)
          .optional(),
        twoStepPin: z
          .string()
          .regex(/^\d{6}$/)
          .optional(),
        // Meta app id: needed for the Resumable Upload API (media template samples).
        appId: z
          .string()
          .regex(/^\d{5,25}$/)
          .optional(),
      })
      .strict(),
    secretKeys: ['accessToken', 'appSecret', 'verifyToken', 'twoStepPin'],
    generated: { verifyToken: () => randomToken(24) },
  },
  telegram: {
    schema: z
      .object({
        botToken: z.string().regex(/^\d{3,20}:[A-Za-z0-9_-]{20,80}$/),
        botUsername: z
          .string()
          .regex(/^[A-Za-z0-9_]{3,64}$/)
          .optional(),
        secretToken: z
          .string()
          .regex(/^[A-Za-z0-9_-]{16,256}$/)
          .optional(),
      })
      .strict(),
    secretKeys: ['botToken', 'secretToken'],
    generated: { secretToken: () => randomToken(32) },
  },
  seven: {
    schema: z
      .object({
        apiKey: secret(256),
        signingKey: secret(256),
        senderId: z
          .string()
          .regex(/^[A-Za-z0-9 ]{1,11}$|^\+?\d{3,16}$/)
          .optional(),
      })
      .strict(),
    secretKeys: ['apiKey', 'signingKey'],
    generated: {},
  },
  twilio: {
    schema: z
      .object({
        accountSid: z.string().regex(/^AC[0-9a-f]{32}$/),
        authToken: z.string().regex(/^[0-9a-f]{32}$/),
        apiKeySid: z
          .string()
          .regex(/^SK[0-9a-f]{32}$/)
          .optional(),
        apiKeySecret: secret(128).optional(),
        from: z
          .string()
          .regex(/^\+\d{6,16}$|^[A-Za-z0-9 ]{1,11}$/)
          .optional(),
        messagingServiceSid: z
          .string()
          .regex(/^MG[0-9a-f]{32}$/)
          .optional(),
        // RCS only: let Twilio fall back to SMS by itself (off: MessageGate's chain decides).
        twilioFallback: z.boolean().optional(),
        // Shared webhook signing key (X-Twilio-Webhooks-Signature-Settings).
        webhookKeyId: z
          .string()
          .regex(/^[A-Za-z0-9_-]{1,128}$/)
          .optional(),
        webhookKeySecret: secret(256).optional(),
      })
      .strict()
      .refine((c) => Boolean(c.from || c.messagingServiceSid), { message: 'from or messagingServiceSid is required' }),
    secretKeys: ['authToken', 'apiKeySecret', 'webhookKeySecret'],
    generated: {},
  },
});

/** What several accounts of one Twilio login share; the sender differs per channel. */
const TWILIO_LOGIN = ['accountSid', 'authToken', 'apiKeySid', 'apiKeySecret', 'webhookKeyId', 'webhookKeySecret'];

const baseSchema = z
  .object({
    channel: z.enum(['whatsapp', 'rcs', 'telegram', 'sms']),
    provider: z.enum(['meta', 'telegram', 'seven', 'twilio']),
    name: z.string().trim().min(1).max(120),
    isActive: z.boolean().default(true),
    isDefault: z.boolean().default(false),
    priority: z.number().int().min(1).max(1000).default(100),
    limits: z
      .object({
        perSecond: z.number().int().min(1).max(1000).optional(),
        perDay: z.number().int().min(1).max(10_000_000).optional(),
      })
      .strict()
      .default({}),
    config: z.record(z.string(), z.unknown()),
    // Twilio: id of an account whose login is used, so that SMS, RCS and
    // WhatsApp need it only once. The server copies it; it is never returned.
    loginFrom: z.string().max(32).optional(),
  })
  .strict();

/**
 * What can change once an account exists. The defaults are for new accounts
 * only: zod also fills them in for fields a change leaves out.
 */
const patchSchema = z
  .object(
    Object.fromEntries(
      ['name', 'isActive', 'isDefault', 'priority', 'limits', 'config'].map((key) => {
        const field = baseSchema.shape[key];
        return [key, (field instanceof z.ZodDefault ? field.unwrap() : field).optional()];
      })
    )
  )
  .strict();

/** Throughput of a WhatsApp Business App number that also uses the Cloud API (coexistence). */
const COEXISTENCE_PER_SECOND = 20;

/**
 * @param {import('./context').CoreContext} ctx
 */
function createAccounts(ctx) {
  // An unreadable config (changed encryption key) reads as empty: the account
  // shows its secrets as unset and must be re-entered.
  const decrypt = (row) => tryOpen(row.config_sealed, PURPOSE, ctx.encryptionKey, {});

  /**
   * @param {object} row
   * @returns {object} Public DTO without secrets.
   */
  function toDto(row) {
    const provider = PROVIDER_CONFIG[row.provider];
    const config = decrypt(row);
    const publicConfig = {};
    const secretsSet = {};
    for (const [key, value] of Object.entries(config)) {
      if (provider?.secretKeys.includes(key)) secretsSet[key] = Boolean(value);
      else publicConfig[key] = value;
    }
    return {
      id: row.document_id,
      channel: row.channel,
      provider: row.provider,
      name: row.name,
      isActive: Boolean(row.is_active),
      isDefault: Boolean(row.is_default),
      priority: Number(row.priority),
      limits: parseJson(row.limits, {}),
      config: publicConfig,
      secretsSet,
      webhookUrl: webhookUrl(row),
      webhookRegistration: registrationDto(row),
      ...(row.provider === 'telegram' ? { receivesPolls: receivesPolls(row) } : {}),
      ...(isTwilioWhatsapp(row) ? { whatsappSender: parseJson(row.webhook_state, null)?.sender ?? null } : {}),
      health: {
        status: row.health_status || 'unknown',
        code: row.health_code || null,
        at: row.health_at ? Number(row.health_at) : null,
      },
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  /**
   * Whether Telegram sends poll votes for this bot. Bots connected before 1.7
   * registered only messages and button presses; "Test connection" registers
   * the webhook again. https://core.telegram.org/bots/api#setwebhook
   *
   * @param {object} row - Telegram account row.
   * @returns {boolean}
   */
  function receivesPolls(row) {
    const updates = parseJson(row.webhook_state, null)?.updates;
    return Array.isArray(updates) && updates.includes('poll_answer');
  }

  /** @param {object} row @returns {boolean} WhatsApp number at Twilio. */
  function isTwilioWhatsapp(row) {
    return row.provider === 'twilio' && row.channel === 'whatsapp';
  }

  /**
   * Checks a WhatsApp number at Twilio: whether it exists, is online and
   * delivers replies to this server. An empty webhook address is filled in,
   * and so is one of this server that no account answers any more (deleted,
   * deactivated or another Twilio login). One that belongs to another system
   * is only reported.
   *
   * @param {object} row
   * @param {object} config - Decrypted config.
   * @returns {Promise<{status: string|null, webhook: 'ours'|'other'|'none'|'service'|'console'|'unknown', code?: string}>}
   *   `code` says why the number cannot be used; `service`/`console`: set by the owner at Twilio
   * @sideeffect May set the webhook address of the number at Twilio; stores the result.
   */
  async function checkWhatsappSender(row, config) {
    const adapter = ctx.adapter('twilio');
    const call = { config, settings: ctx.config.providers.twilio || {}, fetchImpl: ctx.fetchImpl };
    const target = webhookUrl(row);
    const check = async () => {
      if (!config.from) return { status: null, webhook: 'service' };
      if (config.from === adapter.WHATSAPP_SANDBOX) return { status: 'SANDBOX', webhook: 'console' };
      const { ok, sender } = await adapter.whatsappSender({ ...call, number: config.from });
      // The login works but may not list senders: sending can still work.
      if (!ok) return { status: null, webhook: 'unknown' };
      if (!sender) return { status: null, webhook: 'unknown', code: 'TWILIO_63007' };
      const { status, callbackUrl, statusCallbackUrl, sid } = sender;
      const prefix = ctx.publicUrl ? `${ctx.apiBase}/webhooks/twilio/` : null;
      const here = Boolean(callbackUrl && prefix && callbackUrl.startsWith(prefix));
      // Every working Twilio address of this server accepts WhatsApp messages.
      const behind = here ? await api.byWebhookPath('twilio', callbackUrl.slice(prefix.length)) : null;
      const works =
        Boolean(behind) &&
        (behind.id === row.id || (Boolean(behind.is_active) && decrypt(behind).accountSid === config.accountSid));
      let webhook = 'none';
      if (works) webhook = 'ours';
      else if (callbackUrl && !here) webhook = 'other';
      else if (target && checkUrl(target).ok) {
        const set = await adapter.setSenderWebhook({ ...call, sid, callbackUrl: target, statusCallbackUrl });
        if (set.ok) webhook = 'ours';
      }
      return { status, webhook, ...(status.startsWith('ONLINE') ? {} : { code: 'WHATSAPP_SENDER_OFFLINE' }) };
    };
    const sender = await check();
    await saveWebhookState(row.id, { sender, url: target });
    return sender;
  }

  /**
   * Public view of the provider webhook registration (seven.io only): no
   * hook ids, no URLs, no secrets.
   *
   * @param {object} row
   * @returns {{status: string, code: string|null, at: number|null, events: string[], managed: number, conflict: boolean}|null}
   */
  function registrationDto(row) {
    if (row.provider !== 'seven') return null;
    const state = parseJson(row.webhook_state, null);
    if (!state || typeof state !== 'object') return null;
    return {
      status: String(state.status || 'unknown'),
      code: state.code ? String(state.code) : null,
      at: Number(state.at) || null,
      events: Array.isArray(state.events) ? state.events.map(String) : [],
      managed: Array.isArray(state.managed) ? state.managed.length : 0,
      conflict: Boolean(state.conflict),
    };
  }

  /**
   * Which of MessageGate's event types the listed hooks deliver to `target`
   * in a body MessageGate reads (request method JSON, enabled; `all` covers
   * every event), and whether a hook for `target` uses another method.
   *
   * @param {Array<{targetUrl: string, eventType: string, requestMethod: string, enabled: boolean}>} hooks
   * @param {string} target
   * @returns {{events: string[], conflict: boolean}}
   */
  function coverage(hooks, target) {
    const mine = hooks.filter((h) => h.targetUrl === target);
    const events = SEVEN_HOOK_EVENTS.filter((ev) =>
      mine.some((h) => h.enabled && h.requestMethod === 'JSON' && (h.eventType === ev || h.eventType === 'all'))
    );
    const conflict = mine.some((h) => h.enabled && h.requestMethod !== 'JSON');
    return { events, conflict };
  }

  /**
   * @param {number} id
   * @param {object} state
   * @returns {Promise<void>}
   */
  async function saveWebhookState(id, state) {
    await ctx
      .knex(T.accounts)
      .where('id', id)
      .update({ webhook_state: JSON.stringify({ ...state, at: ctx.now() }) });
  }

  /**
   * Runs `fn` while holding the per-account webhook lease, so two admins (or
   * two processes) never register the same hooks twice.
   *
   * @template T
   * @param {object} row
   * @param {() => Promise<T>} fn
   * @returns {Promise<T|null>} null when another process holds the lease.
   */
  async function withHookLease(row, fn) {
    const key = `seven-hooks:${row.id}`;
    // One holder per call: two requests in the same process must not share the lease.
    const holder = `${crypto.randomBytes(4).toString('hex')}:${ctx.nodeId}`.slice(0, 64);
    if (!(await acquireLease(ctx.knex, key, holder, 60_000, ctx.now()))) return null;
    try {
      return await fn();
    } finally {
      await releaseLease(ctx.knex, key, holder);
    }
  }

  /**
   * Registers the seven.io webhooks of an account (issue #17): one hook per
   * event type (`dlr`, `sms_mo`) with request method JSON for the account's
   * webhook URL. Idempotent: existing hooks are listed first and an event
   * already delivered to this URL as JSON is not registered again. Hooks
   * MessageGate did not create are never changed or deleted; a hook for this
   * URL with another request method is reported as `conflict`.
   *
   * Docs: https://docs.seven.io/en/rest-api/endpoints/webhooks (read 2026-11-24).
   *
   * @param {object} row
   * @param {object} config - Decrypted config.
   * @returns {Promise<{status: 'registered'|'failed'|'skipped', code: string|null}>}
   * @sideeffect Creates hooks at seven.io; stores their ids in `webhook_state`.
   */
  async function registerSevenHooks(row, config) {
    const target = webhookUrl(row);
    if (!target) {
      await saveWebhookState(row.id, { status: 'skipped', code: 'PUBLIC_URL_MISSING', events: [], managed: [] });
      return { status: 'skipped', code: 'PUBLIC_URL_MISSING' };
    }
    if (!checkUrl(target).ok) {
      // seven.io cannot reach a local or plain-http URL; nothing is registered.
      await saveWebhookState(row.id, { status: 'skipped', code: 'PUBLIC_URL_NOT_PUBLIC', events: [], managed: [] });
      return { status: 'skipped', code: 'PUBLIC_URL_NOT_PUBLIC' };
    }
    const adapter = ctx.adapter('seven');
    const settings = ctx.config.providers.seven || {};
    const outcome = await withHookLease(row, async () => {
      const fresh = (await api.getRowById(row.id)) || row;
      const previous = parseJson(fresh.webhook_state, {}) || {};
      const listed = await adapter.listHooks({ config, settings, fetchImpl: ctx.fetchImpl });
      if (!listed.ok) {
        await saveWebhookState(row.id, { ...previous, status: 'failed', code: listed.code });
        return { status: 'failed', code: listed.code };
      }
      // Keep only the hooks MessageGate created that still exist with the URL they were created for.
      const managed = (Array.isArray(previous.managed) ? previous.managed : []).filter((m) =>
        listed.hooks.some((h) => h.id === m.id && h.targetUrl === m.targetUrl)
      );
      const { events: covered, conflict } = coverage(listed.hooks, target);
      let code = null;
      for (const eventType of SEVEN_HOOK_EVENTS) {
        if (covered.includes(eventType)) continue;
        const created = await adapter.createHook({
          config,
          targetUrl: target,
          eventType,
          settings,
          fetchImpl: ctx.fetchImpl,
        });
        if (created.ok) {
          managed.push({ id: created.id, event: eventType, targetUrl: target });
          covered.push(eventType);
        } else code = code || created.code;
      }
      const status = code ? 'failed' : 'registered';
      await saveWebhookState(row.id, { status, code, events: covered, managed, conflict, targetUrl: target });
      return { status, code };
    });
    if (!outcome) return { status: 'failed', code: 'WEBHOOK_BUSY' };
    if (outcome.status === 'failed') {
      ctx.log.warn(`[magic-messagegate] seven.io webhook registration failed (${outcome.code})`);
    }
    return outcome;
  }

  /**
   * Deletes the seven.io hooks MessageGate created for an account. A hook is
   * deleted only when seven.io still lists it with the id and URL recorded
   * at creation; everything else is left alone.
   *
   * @param {object} row
   * @param {object} config
   * @returns {Promise<{removed: number, failed: number, code: string|null}>}
   * @throws {MessageGateError} PROVIDER_ERROR when the hook list cannot be read.
   * @sideeffect Deletes hooks at seven.io; updates `webhook_state`.
   */
  async function removeSevenHooks(row, config) {
    const adapter = ctx.adapter('seven');
    const settings = ctx.config.providers.seven || {};
    const outcome = await withHookLease(row, async () => {
      const fresh = (await api.getRowById(row.id)) || row;
      const previous = parseJson(fresh.webhook_state, {}) || {};
      const managed = Array.isArray(previous.managed) ? previous.managed : [];
      const listed = await adapter.listHooks({ config, settings, fetchImpl: ctx.fetchImpl });
      if (!listed.ok) throw new MessageGateError('PROVIDER_ERROR', undefined, { reason: listed.code });
      const kept = [];
      let removed = 0;
      let code = null;
      for (const m of managed) {
        const hook = listed.hooks.find((h) => h.id === m.id);
        // Gone already, or the id now belongs to another URL: not ours to delete.
        if (!hook || hook.targetUrl !== m.targetUrl) continue;
        const res = await adapter.deleteHook({ config, id: m.id, settings, fetchImpl: ctx.fetchImpl });
        if (res.ok) removed += 1;
        else {
          kept.push(m);
          code = code || res.code;
        }
      }
      const deleted = new Set(managed.filter((m) => !kept.includes(m)).map((m) => m.id));
      const target = webhookUrl(fresh);
      const left = target
        ? coverage(
            listed.hooks.filter((h) => !deleted.has(h.id)),
            target
          )
        : { events: [], conflict: false };
      let status = 'removed';
      if (code) status = 'failed';
      else if (left.events.length) status = 'registered';
      await saveWebhookState(row.id, {
        status,
        code,
        events: left.events,
        managed: kept,
        conflict: left.conflict,
        targetUrl: previous.targetUrl || target,
      });
      return { removed, failed: kept.length, code };
    });
    if (!outcome) throw new MessageGateError('STATE_CHANGED');
    return outcome;
  }

  /**
   * @param {object} row
   * @returns {string|null}
   */
  function webhookUrl(row) {
    if (!ctx.publicUrl) return null;
    return `${ctx.apiBase}/webhooks/${row.provider}/${row.webhook_path}`;
  }

  /**
   * Whether the provider has the current webhook address, as far as
   * MessageGate enters it (Telegram, seven.io, WhatsApp numbers at Twilio).
   * Also true when there is nothing to enter: another provider, an address
   * the provider cannot reach, or hooks an admin removed.
   *
   * @param {object} row
   * @returns {boolean}
   */
  function webhookReady(row) {
    const target = webhookUrl(row);
    if (!target?.startsWith('https:')) return true;
    const state = parseJson(row.webhook_state, null) || {};
    if (row.provider === 'telegram') return state.url === target;
    if (!checkUrl(target).ok) return true;
    if (row.provider === 'seven')
      return state.status === 'removed' || (state.status === 'registered' && state.targetUrl === target);
    return !isTwilioWhatsapp(row) || (state.url === target && state.sender?.webhook !== 'none');
  }

  /**
   * A definition as `update` would store it, so that it can be compared.
   *
   * @param {object} row
   * @param {object} given - Definition without channel, provider and name.
   * @param {object} login - Login of another Twilio account.
   * @returns {object} Patch
   */
  function patchOf(row, given, login) {
    const patch = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
    if (!given.config && !Object.keys(login).length) return patch;
    const config = { ...login, ...given.config };
    const before = decrypt(row);
    // The two senders are alternatives: naming one takes the place of the other.
    const senders = row.provider === 'twilio' ? ['from', 'messagingServiceSid'] : [];
    const named = senders.filter((key) => config[key]);
    if (named.length === 1) for (const key of senders) if (!config[key]) config[key] = null;
    // Telegram tells the name of a bot; what somebody typed never replaces it.
    if (before.botUsername && [undefined, before.botToken].includes(config.botToken)) delete config.botUsername;
    return { ...patch, config };
  }

  /**
   * Validates provider config; keeps stored secrets for omitted or masked
   * values. `null` removes a value, except one MessageGate generates.
   *
   * @param {string} provider
   * @param {object} incoming
   * @param {object} [previous]
   * @returns {object}
   */
  function buildConfig(provider, incoming, previous = {}) {
    const spec = PROVIDER_CONFIG[provider];
    const merged = { ...previous };
    for (const [key, value] of Object.entries(incoming || {})) {
      if (value === undefined) continue;
      if (value === null) {
        if (!spec.generated[key]) delete merged[key];
        continue;
      }
      if (spec.secretKeys.includes(key) && (value === '' || /^\*+$/.test(String(value)))) continue;
      merged[key] = typeof value === 'string' ? value.trim() : value;
    }
    for (const [key, make] of Object.entries(spec.generated)) if (!merged[key]) merged[key] = make();
    const parsed = spec.schema.safeParse(merged);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new MessageGateError('CONFIG_INVALID', undefined, {
        field: String(issue.path[0] ?? 'config'),
        reason: issue.message.slice(0, 120),
      });
    }
    return parsed.data;
  }

  /**
   * Checks what a channel needs beyond the provider's config.
   *
   * @param {string} channel
   * @param {string} provider
   * @param {object} config
   * @returns {void}
   * @throws {MessageGateError} CONFIG_INVALID
   */
  function checkSender(channel, provider, config) {
    // RCS goes through the Messaging Service that holds the RCS sender.
    if (channel === 'rcs' && !config.messagingServiceSid)
      throw new MessageGateError('CONFIG_INVALID', undefined, { field: 'messagingServiceSid' });
    // An SMS sender may be a name, a WhatsApp sender is always a number.
    if (channel === 'whatsapp' && provider === 'twilio' && config.from && !config.from.startsWith('+'))
      throw new MessageGateError('CONFIG_INVALID', undefined, { field: 'from' });
  }

  /**
   * Login of another Twilio account, for a further channel.
   *
   * @param {string} provider
   * @param {string|undefined} documentId
   * @returns {Promise<object>}
   * @throws {MessageGateError} CONFIG_INVALID
   */
  async function loginOf(provider, documentId) {
    if (!documentId) return {};
    const row = provider === 'twilio' ? await api.getRow(documentId) : null;
    if (row?.provider !== 'twilio') throw new MessageGateError('CONFIG_INVALID', undefined, { field: 'loginFrom' });
    const config = decrypt(row);
    return Object.fromEntries(TWILIO_LOGIN.filter((key) => config[key]).map((key) => [key, config[key]]));
  }

  const api = {
    receivesPolls,
    PROVIDER_CONFIG,
    toDto,
    webhookReady,

    /**
     * @returns {Promise<object[]>}
     */
    async list() {
      const rows = await ctx
        .knex(T.accounts)
        .orderBy([{ column: 'channel' }, { column: 'priority' }, { column: 'id' }]);
      return rows.map(toDto);
    },

    /**
     * @param {string} documentId
     * @returns {Promise<object|null>} Raw row.
     */
    async getRow(documentId) {
      return (await ctx.knex(T.accounts).where('document_id', String(documentId).slice(0, 32)).first()) || null;
    },

    /**
     * Name, provider and public sender of accounts for lists (no secrets).
     *
     * @param {Array<number|null>} ids - Internal account ids.
     * @returns {Promise<Map<number, {id: string, name: string, provider: string, channel: string, sender: string|null}>>}
     */
    async briefByIds(ids) {
      const unique = [...new Set(ids.filter((v) => v != null))];
      if (!unique.length) return new Map();
      const rows = await ctx.knex(T.accounts).whereIn('id', unique);
      return new Map(
        rows.map((row) => {
          const config = decrypt(row);
          const bot = config.botUsername ? `@${config.botUsername}` : null;
          return [
            row.id,
            {
              id: row.document_id,
              name: row.name,
              provider: row.provider,
              channel: row.channel,
              sender: config.from || config.senderId || bot,
            },
          ];
        })
      );
    },

    /**
     * @param {number} id
     * @returns {Promise<object|null>}
     */
    async getRowById(id) {
      return (await ctx.knex(T.accounts).where('id', id).first()) || null;
    },

    /**
     * @param {string} provider
     * @param {string} webhookPath
     * @returns {Promise<object|null>}
     */
    async byWebhookPath(provider, webhookPath) {
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(String(webhookPath))) return null;
      return (await ctx.knex(T.accounts).where({ provider, webhook_path: webhookPath }).first()) || null;
    },

    /** Decrypted config of an account row (server side only). */
    configOf: decrypt,

    /**
     * Active accounts for a channel in send order (default first, then priority).
     *
     * @param {string} channel
     * @param {{inactive?: boolean}} [options] - `inactive`: also deactivated accounts, after the active ones.
     * @returns {Promise<object[]>}
     */
    async forChannel(channel, { inactive = false } = {}) {
      const rows = await ctx
        .knex(T.accounts)
        .where({ channel, ...(inactive ? {} : { is_active: true }) })
        .orderBy([{ column: 'is_default', order: 'desc' }, { column: 'priority' }, { column: 'id' }]);
      return inactive ? [...rows.filter((r) => r.is_active), ...rows.filter((r) => !r.is_active)] : rows;
    },

    /**
     * @param {object} input
     * @returns {Promise<object>} DTO
     */
    async create(input) {
      const parsed = baseSchema.safeParse(input);
      if (!parsed.success) {
        throw new MessageGateError('CONFIG_INVALID', undefined, {
          field: String(parsed.error.issues[0].path[0] ?? ''),
        });
      }
      const data = parsed.data;
      if (!PROVIDERS_BY_CHANNEL[data.channel].includes(data.provider)) {
        throw new MessageGateError('CONFIG_INVALID', undefined, { field: 'provider' });
      }
      const config = buildConfig(data.provider, data.config, await loginOf(data.provider, data.loginFrom));
      checkSender(data.channel, data.provider, config);
      const now = ctx.now();
      const row = {
        document_id: newId(),
        channel: data.channel,
        provider: data.provider,
        name: data.name,
        is_active: data.isActive,
        is_default: data.isDefault,
        priority: data.priority,
        config_sealed: seal(config, PURPOSE, ctx.encryptionKey),
        webhook_path: randomToken(24),
        limits: JSON.stringify(data.limits),
        health_status: 'unknown',
        created_at: now,
        updated_at: now,
      };
      await ctx.knex.transaction(async (trx) => {
        if (data.isDefault)
          await trx(T.accounts).where({ channel: data.channel }).update({ is_default: false, updated_at: now });
        await trx(T.accounts).insert(row);
      });
      const saved = await api.getRow(row.document_id);
      return toDto(saved);
    },

    /**
     * @param {string} documentId
     * @param {object} patch - name, isActive, isDefault, priority, limits, config (partial).
     * @returns {Promise<object>} DTO
     */
    async update(documentId, patch) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      const partial = patchSchema.safeParse(patch || {});
      if (!partial.success) {
        throw new MessageGateError('CONFIG_INVALID', undefined, {
          field: String(partial.error.issues[0].path[0] ?? ''),
        });
      }
      const data = partial.data;
      const now = ctx.now();
      const update = { updated_at: now };
      if (data.name !== undefined) update.name = data.name;
      if (data.isActive !== undefined) update.is_active = data.isActive;
      if (data.isDefault !== undefined) update.is_default = data.isDefault;
      if (data.priority !== undefined) update.priority = data.priority;
      if (data.limits !== undefined) update.limits = JSON.stringify(data.limits);
      if (data.config !== undefined) {
        const config = buildConfig(row.provider, data.config, decrypt(row));
        checkSender(row.channel, row.provider, config);
        update.config_sealed = seal(config, PURPOSE, ctx.encryptionKey);
        const before = decrypt(row);
        // The last test says nothing about other credentials.
        if (!isDeepStrictEqual(config, before))
          Object.assign(update, { health_status: 'unknown', health_code: null, health_at: null });
        // seven.io keeps its state: it lists the hooks to remove later.
        const moved = ['botToken', 'accountSid', 'from', 'messagingServiceSid'].some((k) => config[k] !== before[k]);
        if (moved && row.provider !== 'seven') update.webhook_state = null;
      }
      await ctx.knex.transaction(async (trx) => {
        if (data.isDefault)
          await trx(T.accounts).where({ channel: row.channel }).whereNot('id', row.id).update({ is_default: false });
        await trx(T.accounts).where('id', row.id).update(update);
      });
      return toDto(await api.getRow(documentId));
    },

    /**
     * Creates the account with this channel, provider and name, or changes it
     * where it differs from the input. What the input leaves out stays as it is.
     *
     * @param {object} input - As in `create`.
     * @returns {Promise<{change: 'created'|'updated'|'unchanged', account: object}>} DTO without secrets.
     * @throws {MessageGateError} CONFIG_INVALID
     */
    async define(input) {
      const { channel, provider, name, loginFrom, ...given } = input || {};
      const known = [channel, provider, name].every((value) => typeof value === 'string');
      const row = known
        ? await ctx.knex(T.accounts).where({ channel, provider, name: name.trim() }).orderBy('id').first()
        : null;
      if (!row) return { change: 'created', account: await api.create(input) };
      const patch = patchOf(row, given, await loginOf(provider, loginFrom));
      const parsed = patchSchema.safeParse(patch);
      const before = { ...toDto(row), config: decrypt(row) };
      const after = parsed.success && {
        ...parsed.data,
        ...(patch.config ? { config: buildConfig(provider, patch.config, before.config) } : {}),
        ...(patch.limits ? { limits: JSON.parse(JSON.stringify(parsed.data.limits)) } : {}),
      };
      // What does not pass the schema is refused by `update`.
      if (after && Object.entries(after).every(([key, value]) => isDeepStrictEqual(value, before[key])))
        return { change: 'unchanged', account: toDto(row) };
      return { change: 'updated', account: await api.update(row.document_id, patch) };
    },

    /**
     * @param {string} documentId
     * @returns {Promise<void>}
     */
    async remove(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      // Hooks MessageGate registered at seven.io would keep calling a URL that
      // no longer exists (seven.io retries for days): delete them first, best effort.
      if (row.provider === 'seven' && registrationDto(row)?.managed) {
        try {
          await removeSevenHooks(row, decrypt(row));
        } catch (error) {
          ctx.log.warn(
            `[magic-messagegate] seven.io webhooks of a deleted account were not removed (${error?.details?.reason || error?.code || 'ERROR'})`
          );
        }
      }
      await ctx.knex(T.accounts).where('id', row.id).del();
    },

    /**
     * Removes the provider webhooks MessageGate registered for an account
     * (seven.io). Hooks created elsewhere stay.
     *
     * @param {string} documentId
     * @returns {Promise<{removed: number, failed: number, code: string|null, account: object}>}
     * @throws {MessageGateError} NOT_FOUND, INVALID_REQUEST (not a seven.io account), PROVIDER_ERROR, STATE_CHANGED
     * @sideeffect Deletes hooks at seven.io.
     */
    async removeWebhook(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      if (row.provider !== 'seven') throw new MessageGateError('INVALID_REQUEST', undefined, { field: 'provider' });
      const result = await removeSevenHooks(row, decrypt(row));
      return { ...result, account: toDto(await api.getRowById(row.id)) };
    },

    /**
     * Records the health of an account after a send or a test.
     *
     * @param {number} id
     * @param {boolean} ok
     * @param {string|null} code
     * @returns {Promise<void>}
     */
    async setHealth(id, ok, code) {
      await ctx
        .knex(T.accounts)
        .where('id', id)
        .update({
          health_status: ok ? 'ok' : 'error',
          health_code: ok ? null : String(code || 'ERROR').slice(0, 64),
          health_at: ctx.now(),
        });
    },

    /**
     * Completes Meta Embedded Signup on the server: exchanges the code
     * (valid for 5 minutes, Embedded Signup implementation guide) for a
     * business token, subscribes the app to the WABA, registers a
     * new number (random two-step PIN, stored encrypted) or, for a WhatsApp
     * Business App number (Coexistence), skips registration and starts the
     * one-time contacts and history syncs; such a number sends at most 20
     * messages per second (Meta: coexistence numbers are fixed at 20 mps),
     * so its account gets `limits.perSecond: 20`. The app secret never leaves the
     * server: it comes from the plugin config.
     *
     * @param {object} input - See embeddedSignupSchema.
     * @returns {Promise<{account: object, steps: object}>}
     * @throws {MessageGateError} EMBEDDED_SIGNUP_DISABLED, CONFIG_INVALID, PROVIDER_ERROR
     */
    async completeEmbeddedSignup(input) {
      const signup = ctx.config.providers.meta.embeddedSignup || {};
      if (!signup.appId || !signup.appSecret || !signup.configId) {
        throw new MessageGateError('EMBEDDED_SIGNUP_DISABLED');
      }
      const parsed = embeddedSignupSchema.safeParse(input || {});
      if (!parsed.success) {
        throw new MessageGateError('CONFIG_INVALID', undefined, {
          field: String(parsed.error.issues[0].path[0] ?? ''),
        });
      }
      const data = parsed.data;
      const adapter = ctx.adapter('meta');
      const settings = ctx.config.providers.meta || {};
      const exchanged = await adapter.exchangeCode({
        appId: signup.appId,
        appSecret: signup.appSecret,
        code: data.code,
        settings,
        fetchImpl: ctx.fetchImpl,
      });
      if (!exchanged.ok)
        throw new MessageGateError('PROVIDER_ERROR', undefined, { step: 'exchange', reason: exchanged.code });

      const coexistence = data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING';
      const config = {
        accessToken: exchanged.accessToken,
        phoneNumberId: data.phoneNumberId,
        wabaId: data.wabaId,
        appSecret: signup.appSecret,
        onboarding: 'embedded',
        coexistence,
        ...(data.businessId ? { businessId: data.businessId } : {}),
        ...(coexistence ? {} : { twoStepPin: String(crypto.randomInt(100000, 1000000)) }),
      };
      const steps = { exchange: 'ok', subscribe: null, register: null, contactsSync: null, historySync: null };
      const sub = await adapter.subscribeApp({ config, settings, fetchImpl: ctx.fetchImpl });
      steps.subscribe = sub.ok ? 'ok' : sub.code;
      if (!sub.ok) throw new MessageGateError('PROVIDER_ERROR', undefined, { step: 'subscribe', reason: sub.code });
      if (coexistence) {
        const contacts = await adapter.startBusinessAppSync({
          config,
          syncType: 'smb_app_state_sync',
          settings,
          fetchImpl: ctx.fetchImpl,
        });
        steps.contactsSync = contacts.ok ? 'started' : contacts.code;
        const history = await adapter.startBusinessAppSync({
          config,
          syncType: 'history',
          settings,
          fetchImpl: ctx.fetchImpl,
        });
        steps.historySync = history.ok ? 'started' : history.code;
      } else {
        const reg = await adapter.registerNumber({
          config,
          pin: config.twoStepPin,
          settings,
          fetchImpl: ctx.fetchImpl,
        });
        steps.register = reg.ok ? 'ok' : reg.code;
        if (!reg.ok) throw new MessageGateError('PROVIDER_ERROR', undefined, { step: 'register', reason: reg.code });
      }
      const account = await api.create({
        channel: 'whatsapp',
        provider: 'meta',
        name: data.name,
        isDefault: data.isDefault,
        config,
        // https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users
        ...(coexistence ? { limits: { perSecond: COEXISTENCE_PER_SECOND } } : {}),
      });
      return { account, steps };
    },

    /**
     * Meta webhook verify token of a manually connected number (admin only).
     *
     * @param {string} documentId
     * @returns {Promise<{verifyToken: string|null}>}
     */
    async verifyToken(documentId) {
      const row = await api.getRow(documentId);
      if (!row || row.provider !== 'meta') throw new MessageGateError('NOT_FOUND');
      return { verifyToken: decrypt(row).verifyToken || null };
    },

    /**
     * Calls the provider with the stored credentials and records the health.
     * When the credentials work, the webhook is registered too: Telegram with
     * `setWebhook`, seven.io with its hooks API (`info.webhook` is
     * `registered`, `failed` or `skipped`, `info.webhookCode` says why). For a
     * WhatsApp number at Twilio `info.sender` tells its state.
     *
     * @param {string} documentId
     * @returns {Promise<{ok: boolean, code: string|null, info: object}>}
     * @throws {MessageGateError} NOT_FOUND
     * @sideeffect Records the account health; may register provider webhooks.
     */
    async testConnection(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      const adapter = ctx.adapter(row.provider);
      const config = decrypt(row);
      const settings = ctx.config.providers[row.provider] || {};
      const result = await adapter.testConnection({ config, settings, fetchImpl: ctx.fetchImpl });
      if (result.ok && row.provider === 'telegram' && webhookUrl(row)) {
        const hook = await adapter.setWebhook({
          config,
          webhookUrl: webhookUrl(row),
          secretToken: config.secretToken,
          settings,
          fetchImpl: ctx.fetchImpl,
        });
        result.info.webhook = hook.ok ? 'registered' : 'failed';
        if (hook.ok) {
          // Which updates Telegram sends us; polls are only used when votes come back.
          await ctx
            .knex(T.accounts)
            .where('id', row.id)
            .update({
              webhook_state: JSON.stringify({ updates: hook.updates || [], url: webhookUrl(row), at: ctx.now() }),
            });
        }
        if (result.info.username && result.info.username !== config.botUsername) {
          await ctx
            .knex(T.accounts)
            .where('id', row.id)
            .update({
              config_sealed: seal({ ...config, botUsername: result.info.username }, PURPOSE, ctx.encryptionKey),
            });
        }
      }
      if (result.ok && row.provider === 'seven') {
        // seven.io: register the status report and inbound SMS hooks (issue #17).
        const hook = await registerSevenHooks(row, config);
        result.info.webhook = hook.status;
        if (hook.code) result.info.webhookCode = hook.code;
      }
      if (result.ok && isTwilioWhatsapp(row)) {
        const sender = await checkWhatsappSender(row, config);
        result.info.sender = sender;
        if (sender.code) Object.assign(result, { ok: false, code: sender.code });
      }
      await api.setHealth(row.id, result.ok, result.code);
      return result;
    },
  };
  return api;
}

module.exports = { createAccounts, PROVIDER_CONFIG, COEXISTENCE_PER_SECOND };
