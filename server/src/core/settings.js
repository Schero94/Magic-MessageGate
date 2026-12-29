'use strict';

/**
 * Admin-editable settings, stored as one JSON row in `mg_meta` with a
 * revision counter. Saves are compare-and-swap on the revision, so two admins
 * saving at the same time get a STATE_CHANGED error instead of overwriting
 * each other. Every process re-reads the row at most every few seconds.
 */
const { z } = require('zod');
const { T } = require('../store/schema');
const { affected } = require('../store/coordination');
const { MessageGateError } = require('../utils/errors');
const { parseJson } = require('./context');
const { DEFAULT_INBOUND_TYPES } = require('../utils/filetype');

/** Events an owner can forward to the outgoing webhook. */
const HOOK_EVENTS = ['message.received', 'message.status', 'media.ready', 'media.failed'];

const CHANNELS = ['whatsapp', 'rcs', 'telegram', 'sms', 'email'];
/** Only e-mail may follow an SMS: an SMS reaches every phone and costs money. */
const smsLast = (chain) => {
  const at = chain.indexOf('sms');
  return at < 0 || chain.slice(at + 1).every((channel) => channel === 'email');
};
const channelList = z
  .array(z.enum(CHANNELS))
  .min(1)
  .max(5)
  .refine((list) => new Set(list).size === list.length, { message: 'channels must be unique' });

/**
 * Webhook receipts are kept at least as long as Meta retries a webhook
 * (7 days, https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview).
 */
const MIN_RECEIPT_DAYS = 7;

const settingsSchema = z
  .object({
    defaultCountry: z.string().regex(/^[A-Z]{2}$/),
    requireConsent: z.boolean(),
    optOutKeywords: z.array(z.string().trim().min(2).max(24)).max(20),
    routing: z
      .object({
        defaultChain: channelList,
        // Minutes without a delivery report until the next channel takes
        // over; 0: only a failure does. WhatsApp may still deliver later, so
        // the contact can get the message twice.
        nextChannelAfterMinutes: z.number().int().min(0).max(1440),
        rules: z
          .array(
            z
              .object({
                id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
                name: z.string().trim().min(1).max(80),
                templateKeys: z.array(z.string().max(120)).max(50).default([]),
                countries: z
                  .array(z.string().regex(/^[A-Z]{2}$/))
                  .max(50)
                  .default([]),
                tags: z.array(z.string().max(40)).max(20).default([]),
                chain: channelList,
              })
              .strict()
          )
          .max(50),
      })
      .strict(),
    fallback: z
      .object({
        emailEnabled: z.boolean(),
        emailTemplateReferenceId: z.number().int().positive().nullable(),
      })
      .strict(),
    lookup: z
      .object({
        enabled: z.boolean(),
        accountId: z.string().max(32).nullable(),
        cacheDays: z.number().int().min(1).max(365),
        monthlyBudget: z.number().int().min(0).max(1_000_000),
        // seven.io HLR (is the number assigned and active), shares the budget.
        hlrEnabled: z.boolean(),
        hlrAccountId: z.string().max(32).nullable(),
        blockInactiveNumbers: z.boolean(),
      })
      .strict(),
    attachments: z
      .object({
        linkTtlHours: z.number().int().min(1).max(720),
      })
      .strict(),
    inbound: z
      .object({
        retentionDays: z.number().int().min(1).max(3650),
        // Many answers name no message (SMS has no reply context, WhatsApp and
        // Telegram users rarely quote). Within this window they are linked to
        // the last message sent to the contact on that channel.
        replyWindowHours: z.number().int().min(1).max(720),
      })
      .strict(),
    inboundMedia: z
      .object({
        storage: z.enum(['media-library', 'none']),
        maxMb: z.number().int().min(1).max(100),
        allowedTypes: z.array(z.enum(DEFAULT_INBOUND_TYPES)).max(DEFAULT_INBOUND_TYPES.length),
      })
      .strict(),
    outgoingWebhook: z
      .object({
        enabled: z.boolean(),
        // https is enforced on save and before every delivery; http only with
        // the development flag outgoingWebhooks.allowPrivateHosts.
        url: z
          .string()
          .url()
          .max(500)
          .regex(/^https?:\/\//)
          .nullable(),
        events: z.array(z.enum(HOOK_EVENTS)).max(HOOK_EVENTS.length),
      })
      .strict(),
    retention: z
      .object({
        messageDays: z.number().int().min(1).max(3650),
        // Meta retries webhooks for up to 7 days, so receipts (dedupe keys)
        // must live at least that long.
        receiptDays: z.number().int().min(MIN_RECEIPT_DAYS).max(90),
        // Keep the sent text (encrypted) with the message for the log.
        // One-time codes are never kept.
        storeText: z.boolean(),
      })
      .strict(),
  })
  .strict();

const DEFAULTS = Object.freeze({
  defaultCountry: 'DE',
  requireConsent: true,
  optOutKeywords: ['STOP', 'STOPP', 'ABMELDEN', 'UNSUBSCRIBE'],
  // Since 1.7. Installations with saved settings keep their own order.
  routing: { defaultChain: ['rcs', 'whatsapp', 'telegram', 'sms'], nextChannelAfterMinutes: 0, rules: [] },
  // E-mail is opt-in: MessageGate never sends e-mail itself, it only hands
  // the message to Magic Mail when this is turned on.
  fallback: { emailEnabled: false, emailTemplateReferenceId: null },
  lookup: {
    enabled: false,
    accountId: null,
    cacheDays: 30,
    monthlyBudget: 500,
    hlrEnabled: false,
    hlrAccountId: null,
    blockInactiveNumbers: false,
  },
  attachments: { linkTtlHours: 72 },
  inbound: { retentionDays: 90, replyWindowHours: 72 },
  inboundMedia: { storage: 'media-library', maxMb: 25, allowedTypes: [...DEFAULT_INBOUND_TYPES] },
  outgoingWebhook: { enabled: false, url: null, events: ['message.received', 'message.status'] },
  retention: { messageDays: 90, receiptDays: 7, storeText: true },
});

const CACHE_MS = 3_000;

/**
 * Merges stored or submitted settings with the defaults, one level deep, so
 * settings written by an older version (or an older admin) gain new keys such
 * as `lookup.hlrEnabled` instead of failing validation.
 *
 * @param {object} value
 * @returns {object}
 */
function withDefaults(value) {
  const merged = structuredClone(DEFAULTS);
  for (const [key, item] of Object.entries(value && typeof value === 'object' ? value : {})) {
    const base = merged[key];
    const nested = (v) => v && typeof v === 'object' && !Array.isArray(v);
    merged[key] = nested(base) && nested(item) ? { ...base, ...item } : item;
  }
  return merged;
}

/**
 * Keeps every stored value that is still valid. One value this version does
 * not know, for example after a downgrade, must not reset all the others.
 *
 * @param {object} merged - Stored settings with the defaults filled in.
 * @returns {object}
 */
function salvage(merged) {
  const pick = (schema, value, fallback) => {
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : structuredClone(fallback);
  };
  return Object.fromEntries(
    Object.entries(settingsSchema.shape).map(([key, schema]) => {
      if (!schema.shape) return [key, pick(schema, merged[key], DEFAULTS[key])];
      const group = Object.entries(schema.shape).map(([name, field]) => [
        name,
        pick(field, merged[key]?.[name], DEFAULTS[key][name]),
      ]);
      return [key, Object.fromEntries(group)];
    })
  );
}

/**
 * @param {import('./context').CoreContext} ctx
 */
function createSettings(ctx) {
  let cache = null;
  let warned = false;

  /**
   * @returns {Promise<{value: object, revision: number}>}
   */
  async function read() {
    const row = await ctx.knex(T.meta).where('meta_key', 'settings').first();
    if (!row) return { value: structuredClone(DEFAULTS), revision: 0 };
    const stored = parseJson(row.meta_value, {});
    const merged = withDefaults(stored);
    // Settings saved before 1.4 may keep receipts for fewer than 7 days;
    // raise them instead of failing validation (which would reset every
    // setting to its default).
    if (Number.isFinite(merged.retention?.receiptDays) && merged.retention.receiptDays < MIN_RECEIPT_DAYS) {
      merged.retention = { ...merged.retention, receiptDays: MIN_RECEIPT_DAYS };
    }
    const parsed = settingsSchema.safeParse(merged);
    if (!parsed.success && !warned) {
      warned = true;
      ctx.log.warn(
        `[magic-messagegate] stored settings contain a value this version does not know (${parsed.error.issues[0].path.join('.') || 'unknown field'}); the others stay in use`
      );
    }
    return { value: parsed.success ? parsed.data : salvage(merged), revision: Number(row.revision) };
  }

  /**
   * SMS comes last in every chain that is new or changed. A chain saved by an
   * older version keeps its order until somebody edits it, so saving another
   * setting never fails or changes how messages are sent.
   *
   * @param {object} routing
   * @returns {Promise<void>}
   * @throws {MessageGateError} CONFIG_INVALID
   */
  async function checkOrder(routing) {
    const chains = [
      { path: 'routing.defaultChain', chain: routing.defaultChain },
      ...routing.rules.map((rule, i) => ({ path: `routing.rules.${i}.chain`, chain: rule.chain, id: rule.id })),
    ].filter((entry) => !smsLast(entry.chain));
    if (!chains.length) return;
    const { value } = await read();
    const stored = (entry) =>
      entry.id ? value.routing.rules.find((rule) => rule.id === entry.id)?.chain : value.routing.defaultChain;
    for (const entry of chains) {
      if (String(stored(entry)) !== String(entry.chain))
        throw new MessageGateError('CONFIG_INVALID', undefined, {
          field: entry.path,
          path: entry.path,
          reason: 'sms-last',
        });
    }
  }

  return {
    DEFAULTS,
    schema: settingsSchema,

    /**
     * Current settings (cached for a few seconds per process).
     *
     * @returns {Promise<object>}
     */
    async get() {
      if (cache && ctx.now() - cache.at < CACHE_MS) return cache.value;
      const { value, revision } = await read();
      cache = { value, revision, at: ctx.now() };
      return value;
    },

    /**
     * @returns {Promise<{value: object, revision: number}>}
     */
    async getWithRevision() {
      const result = await read();
      cache = { ...result, at: ctx.now() };
      return result;
    },

    /**
     * Saves settings when the caller still has the latest revision.
     *
     * @param {object} input - Full settings object.
     * @param {number} expectedRevision
     * @returns {Promise<{value: object, revision: number}>}
     * @throws {MessageGateError} CONFIG_INVALID, STATE_CHANGED
     */
    async save(input, expectedRevision) {
      const parsed = settingsSchema.safeParse(withDefaults(input));
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        // An unknown setting is named in `keys`, not in the path.
        const path = [...issue.path, ...(issue.keys?.slice(0, 1) ?? [])].join('.').slice(0, 120);
        throw new MessageGateError('CONFIG_INVALID', undefined, { field: path, path });
      }
      await checkOrder(parsed.data.routing);
      const text = JSON.stringify(parsed.data);
      const now = ctx.now();
      if (!expectedRevision) {
        try {
          await ctx.knex(T.meta).insert({ meta_key: 'settings', meta_value: text, revision: 1, updated_at: now });
          cache = null;
          return { value: parsed.data, revision: 1 };
        } catch {
          throw new MessageGateError('STATE_CHANGED');
        }
      }
      const result = await ctx
        .knex(T.meta)
        .where({ meta_key: 'settings', revision: expectedRevision })
        .update({ meta_value: text, revision: expectedRevision + 1, updated_at: now });
      if (affected(result) !== 1) throw new MessageGateError('STATE_CHANGED');
      cache = null;
      return { value: parsed.data, revision: expectedRevision + 1 };
    },
  };
}

module.exports = { createSettings, DEFAULTS, settingsSchema, CHANNELS, withDefaults, HOOK_EVENTS, MIN_RECEIPT_DAYS };
