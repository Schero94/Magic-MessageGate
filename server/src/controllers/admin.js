'use strict';

/**
 * Admin API (Strapi admin JWT + RBAC policies on every route, see
 * routes/admin.js). Request bodies are validated with strict zod schemas in
 * the core; ids are bounded strings. Secrets never leave the server.
 */
const { z } = require('zod');
const services = require('../services');

const { coreFor } = services;
const { handle, sendError } = require('./respond');
const { hit } = require('../store/coordination');
const { MessageGateError } = require('../utils/errors');
const { actionId } = require('../permissions');

const id = z.string().regex(/^[a-z0-9]{6,32}$/);
const channel = z.enum(['whatsapp', 'rcs', 'telegram', 'sms']);
const { checkUrl } = require('../utils/url-guard');
const { DEFAULT_VERSION: META_DEFAULT_VERSION } = require('../adapters/meta');
/** Inline display in the admin only for these types; everything else downloads. */
const INLINE = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
  'video/mp4',
]);

/**
 * @param {object} ctx
 * @returns {string}
 */
function paramId(ctx) {
  const parsed = id.safeParse(ctx.params?.id);
  if (!parsed.success) throw new MessageGateError('NOT_FOUND');
  return parsed.data;
}

/**
 * Shared write limit per admin user.
 *
 * @param {object} strapi
 * @param {object} ctx
 * @returns {Promise<boolean>} false when limited (response already set).
 */
async function writeLimit(strapi, ctx) {
  const core = coreFor(strapi);
  const userId = ctx.state?.user?.id ?? 'anon';
  const hits = await hit(core.ctx.knex, `admin-write:${userId}`, 60_000, 1, core.ctx.now());
  if (hits > core.ctx.config.rateLimits.adminWritePerMinute) {
    sendError(ctx, 429, 'RATE_LIMITED', 'Too many requests, try again later');
    return false;
  }
  return true;
}

/**
 * @param {object} query
 * @returns {object}
 */
function listQuery(query = {}) {
  const schema = z
    .object({
      page: z.coerce.number().int().min(1).max(2000).optional(),
      pageSize: z.coerce.number().int().min(1).max(100).optional(),
      status: z
        .enum(['queued', 'held', 'sent', 'delivered', 'read', 'failed', 'uncertain', 'expired', 'discarded'])
        .optional(),
      channel: channel.optional(),
      templateKey: z
        .string()
        .regex(/^[a-z][a-z0-9_]{0,119}$/)
        .optional(),
      from: z.coerce.number().int().positive().optional(),
      to: z.coerce.number().int().positive().optional(),
      // The admin fetch client sends query values unencoded, so a leading "+"
      // arrives as a space; restore it before parsing the number.
      phone: z
        .string()
        .max(40)
        .transform((v) => v.replace(/^ (?=\d)/, '+'))
        .optional(),
      search: z.string().max(60).optional(),
      contactId: id.optional(),
      replied: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
    })
    .strip();
  const parsed = schema.safeParse(query);
  if (!parsed.success)
    throw new MessageGateError('INVALID_REQUEST', undefined, { field: String(parsed.error.issues[0].path[0]) });
  return parsed.data;
}

/**
 * Whether the admin holds a MessageGate permission beyond the route's own.
 *
 * @param {object} ctx
 * @param {string} action
 * @returns {boolean}
 */
const can = (ctx, action) => Boolean(ctx.state?.userAbility?.can(actionId(action)));

/**
 * Full phone numbers are for admins who may read contacts; everyone else
 * gets masked ones.
 *
 * @param {object} ctx
 * @returns {{revealPhone: boolean}}
 */
const phones = (ctx) => ({ revealPhone: can(ctx, 'contacts.read') });

module.exports = ({ strapi }) => {
  const core = () => coreFor(strapi);

  /**
   * List filters plus the default country for numbers in national format.
   *
   * @param {object} ctx
   * @returns {Promise<object>}
   */
  const filters = async (ctx) => {
    const query = listQuery(ctx.query);
    return query.phone ? { ...query, country: (await core().settings.get()).defaultCountry } : query;
  };

  const write = (fn) => async (ctx) => {
    if (!(await writeLimit(strapi, ctx))) return;
    await handle(ctx, () => fn(ctx), strapi);
  };
  const read = (fn) => async (ctx) => handle(ctx, () => fn(ctx), strapi);

  /**
   * Public Embedded Signup values; the app secret never leaves the server.
   *
   * @returns {{enabled: boolean, appId: string|null, configId: string|null, graphVersion: string, webhookUrl: string|null}}
   */
  const signupInfo = () => {
    const c = core();
    const signup = c.ctx.config.providers.meta.embeddedSignup || {};
    return {
      enabled: Boolean(signup.appId && signup.configId && signup.appSecret),
      appId: signup.appId || null,
      configId: signup.configId || null,
      graphVersion: c.ctx.config.providers.meta.graphVersion || META_DEFAULT_VERSION,
      webhookUrl: signup.verifyToken && c.ctx.publicUrl ? `${c.ctx.apiBase}/webhooks/meta/app` : null,
    };
  };

  return {
    // Accounts
    embeddedSignupConfig: read(() => signupInfo()),
    listAccounts: read(() => core().accounts.list()),
    createAccount: write((ctx) => core().accounts.create(ctx.request.body || {})),
    updateAccount: write((ctx) => core().accounts.update(paramId(ctx), ctx.request.body || {})),
    deleteAccount: write(async (ctx) => {
      await core().accounts.remove(paramId(ctx));
      return { deleted: true };
    }),
    completeEmbeddedSignup: write((ctx) => core().accounts.completeEmbeddedSignup(ctx.request.body || {})),
    testAccount: write((ctx) => core().accounts.testConnection(paramId(ctx))),
    // seven.io: deletes only the hooks MessageGate registered on "Test connection".
    removeAccountWebhook: write((ctx) => core().accounts.removeWebhook(paramId(ctx))),
    // The Meta verify token must be pasted into the Meta app dashboard for
    // manually connected numbers; POST (not GET) keeps it out of caches and logs.
    revealVerifyToken: write((ctx) => core().accounts.verifyToken(paramId(ctx))),
    syncTemplates: write((ctx) => core().templates.syncFromMeta(paramId(ctx))),

    // Templates
    listTemplates: read(async (ctx) => {
      const q = z
        .object({
          channel: channel.optional(),
          status: z.string().max(24).optional(),
          search: z.string().max(60).optional(),
        })
        .strip()
        .parse(ctx.query || {});
      return core().templates.list(q, await core().analytics.templateUsage());
    }),
    getTemplate: read(async (ctx) => {
      const row = await core().templates.getRow(paramId(ctx));
      if (!row) throw new MessageGateError('NOT_FOUND');
      // The address for the code sample in the editor; without `server.url` only its path is known.
      return { ...core().templates.toDto(row), sendUrl: `${core().ctx.apiBase}/messages` };
    }),
    createTemplate: write((ctx) => core().templates.create(ctx.request.body || {})),
    updateTemplate: write((ctx) => core().templates.update(paramId(ctx), ctx.request.body || {})),
    deleteTemplate: write(async (ctx) => {
      await core().templates.remove(paramId(ctx));
      return { deleted: true };
    }),
    previewTemplate: read((ctx) => {
      const vars = z.record(z.string().max(60), z.string().max(1024)).optional().parse(ctx.request.body?.variables);
      return core().templates.preview(paramId(ctx), vars);
    }),
    submitTemplate: write(async (ctx) => {
      const accountId = id.parse(ctx.request.body?.accountId);
      const row = await core().templates.getRow(paramId(ctx));
      if (row?.channel === 'rcs') return core().templates.submitToTwilio(paramId(ctx), accountId);
      return core().templates.submitToMeta(paramId(ctx), accountId);
    }),

    // Cross-channel messages: one text, one template per channel
    listCompositions: read(() => core().compositions.list()),
    getComposition: read(async (ctx) => ({
      ...(await core().compositions.get(paramId(ctx))),
      sendUrl: `${core().ctx.apiBase}/messages`,
    })),
    createComposition: write((ctx) => core().compositions.create(ctx.request.body || {})),
    updateComposition: write((ctx) => core().compositions.update(paramId(ctx), ctx.request.body || {})),
    deleteComposition: write(async (ctx) => {
      await core().compositions.remove(paramId(ctx));
      return { deleted: true };
    }),

    // Messages
    listMessages: read(async (ctx) => core().messageLog.list(await filters(ctx), phones(ctx))),
    // Reply texts belong to the inbox permission; without it only their number is returned.
    getMessage: read((ctx) =>
      core().messageLog.get(paramId(ctx), { ...phones(ctx), withReplies: can(ctx, 'inbound.read') })
    ),
    exportMessages: read(async (ctx) =>
      core().messageLog.export(await filters(ctx), { ...phones(ctx), withReplies: can(ctx, 'inbound.read') })
    ),
    sendMessage: write((ctx) => core().sender.send(ctx.request.body || {}, { source: 'admin' })),
    previewMessage: read((ctx) => core().sender.preview(ctx.request.body || {})),

    // Inbox
    listInbound: read(async (ctx) => {
      const q = z
        .object({
          page: z.coerce.number().int().min(1).max(2000).optional(),
          pageSize: z.coerce.number().int().min(1).max(100).optional(),
          channel: channel.optional(),
          kind: z.enum(['text', 'button', 'media', 'location', 'other']).optional(),
          contactId: id.optional(),
          processed: z.enum(['true', 'false']).optional(),
          unread: z.enum(['true']).optional(),
          replyTo: id.optional(),
        })
        .strip()
        .parse(ctx.query || {});
      const { phone, country } = await filters(ctx);
      return core().inbound.list(
        {
          ...q,
          phone,
          country,
          processed: q.processed === undefined ? undefined : q.processed === 'true',
          unread: q.unread === 'true',
        },
        phones(ctx)
      );
    }),
    inboundUnread: read(async () => ({ unread: await core().inbound.unreadCount() })),
    getInbound: read((ctx) => core().inbound.get(paramId(ctx), phones(ctx))),
    inboundProcessed: write((ctx) => core().inbound.markProcessed(paramId(ctx))),
    inboundMedia: async (ctx) =>
      handle(
        ctx,
        async () => {
          const file = await core().inbound.getMedia(paramId(ctx), { as: 'buffer' });
          const inline = INLINE.has(file.mime) && ctx.query?.download !== 'true';
          ctx.set('Content-Type', file.mime);
          ctx.set('Content-Length', String(file.size));
          ctx.set('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${file.filename}"`);
          ctx.set('X-Content-Type-Options', 'nosniff');
          ctx.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
          ctx.set('Cache-Control', 'private, no-store');
          ctx.body = file.data;
          return undefined;
        },
        strapi
      ),
    listConversations: read(async (ctx) => {
      const q = z
        .object({
          limit: z.coerce.number().int().min(1).max(200).optional(),
          channel: channel.optional(),
          unread: z.enum(['true']).optional(),
          open: z.enum(['true']).optional(),
        })
        .strip()
        .parse(ctx.query || {});
      const { phone, country } = await filters(ctx);
      return core().inbound.conversations(
        { ...q, phone, country, unread: q.unread === 'true', open: q.open === 'true' },
        phones(ctx)
      );
    }),
    conversationProcessed: write(async (ctx) => {
      const { upTo } = z
        .object({ upTo: z.number().int().positive() })
        .strict()
        .parse(ctx.request.body || {});
      const contact = await core().contacts.getRow(paramId(ctx));
      if (!contact) throw new MessageGateError('NOT_FOUND');
      return core().inbound.markConversationProcessed(contact.id, upTo);
    }),
    conversation: read(async (ctx) => {
      const contact = await core().contacts.getRow(paramId(ctx));
      if (!contact) throw new MessageGateError('NOT_FOUND');
      const { until } = z
        .object({ until: z.coerce.number().int().positive().optional() })
        .strip()
        .parse(ctx.query || {});
      const history = await core().inbound.history(contact.document_id, { limit: 50, until });
      // An older page: the caller has the contact already, and nothing new was seen.
      if (until) return history;
      const unreadFrom = await core().inbound.firstUnseen(contact.id);
      await core().inbound.markSeen(contact.id, history.items.at(-1)?.at ?? 0);
      const lastInbound = Number(contact.last_inbound_at || 0);
      return {
        ...history,
        unreadFrom,
        ...(await core().inbound.conversationState(contact.id)),
        contact: phones(ctx).revealPhone
          ? await core().contacts.dto(contact)
          : { ...(await core().contacts.dto(contact)), phone: undefined },
        whatsappWindowOpen:
          contact.last_inbound_channel === 'whatsapp' && core().ctx.now() - lastInbound < 24 * 3_600_000,
        windowClosesAt:
          contact.last_inbound_channel === 'whatsapp' && lastInbound ? lastInbound + 24 * 3_600_000 : null,
      };
    }),
    replyInbound: write((ctx) => core().reply(paramId(ctx), ctx.request.body || {}, { source: 'admin' })),
    retryMessage: write((ctx) =>
      core().outbox.retry(paramId(ctx), { confirmDuplicateRisk: ctx.request.body?.confirmDuplicateRisk === true })
    ),
    discardMessage: write((ctx) => core().outbox.discard(paramId(ctx))),
    markMessageSent: write((ctx) => core().outbox.markSent(paramId(ctx))),

    // Contacts
    listContacts: read(async (ctx) => {
      const settings = await core().settings.get();
      return core().contacts.list({ ...listQuery(ctx.query), country: settings.defaultCountry });
    }),
    getContact: read(async (ctx) => {
      const row = await core().contacts.getRow(paramId(ctx));
      if (!row) throw new MessageGateError('NOT_FOUND');
      return core().contacts.dto(row);
    }),
    upsertContact: write(async (ctx) => {
      const body = z
        .object({
          phone: z.string().max(40),
          userId: z.number().int().positive().optional(),
          locale: z.string().max(16).optional(),
        })
        .strict()
        .parse(ctx.request.body || {});
      const settings = await core().settings.get();
      const { row } = await core().contacts.upsertByPhone(body.phone, { ...body, country: settings.defaultCountry });
      return core().contacts.dto(row);
    }),
    setConsent: write(async (ctx) => {
      const body = z
        .object({ channel, status: z.enum(['granted', 'revoked']) })
        .strict()
        .parse(ctx.request.body || {});
      const row = await core().contacts.getRow(paramId(ctx));
      if (!row) throw new MessageGateError('NOT_FOUND');
      await core().contacts.setConsent(row.id, body.channel, body.status, 'admin');
      return core().contacts.dto(await core().contacts.getRowById(row.id));
    }),
    removeSuppression: write(async (ctx) => {
      const ch = channel.parse(ctx.params?.channel);
      const row = await core().contacts.getRow(paramId(ctx));
      if (!row) throw new MessageGateError('NOT_FOUND');
      await core().contacts.unsuppress(row.id, ch);
      // Clearing the WhatsApp block also forgets the learned "not on WhatsApp".
      if (ch === 'whatsapp') await core().contacts.setWhatsappReachability(row.id, 'unknown');
      return core().contacts.dto(await core().contacts.getRowById(row.id));
    }),
    telegramLink: write((ctx) => services.telegram({ strapi }).createLink(paramId(ctx))),
    exportContact: read((ctx) => core().exportContact(paramId(ctx))),
    eraseContact: write(async (ctx) => {
      await core().eraseContact(paramId(ctx));
      return { erased: true };
    }),

    // Lookup, analytics, settings
    lookup: write((ctx) => {
      const body = z
        .object({ phone: z.string().max(40), remote: z.boolean().optional(), hlr: z.boolean().optional() })
        .strict()
        .parse(ctx.request.body || {});
      const remote = body.remote !== false;
      // Remote and HLR lookups are paid and spend the shared monthly budget,
      // so they need the manage permission; read-only admins get the free check.
      if ((remote || body.hlr) && !can(ctx, 'contacts.manage')) {
        throw new MessageGateError('FORBIDDEN');
      }
      return core().lookup.check(body.phone, { remote, hlr: body.hlr === true, rcs: true });
    }),
    lookupBudget: read(() => core().lookup.budgetStatus()),
    analytics: read((ctx) => {
      const q = z
        .object({
          from: z.coerce.number().int().positive().optional(),
          to: z.coerce.number().int().positive().optional(),
        })
        .strip()
        .parse(ctx.query || {});
      return core().analytics.summary(q);
    }),
    getSettings: read(async () => {
      const { value, revision } = await core().settings.getWithRevision();
      return {
        settings: value,
        revision,
        magicMailInstalled: Boolean(core().ctx.magicMail),
        sandbox: core().ctx.config.providers.mode === 'sandbox',
        webhookSecretSet: await core().hooksOut.hasSecret(),
        publicUrl: core().ctx.publicUrl || null,
        embeddedSignup: signupInfo(),
      };
    }),
    updateSettings: write(async (ctx) => {
      const body = z
        .object({ settings: z.record(z.string(), z.unknown()), revision: z.number().int().min(0) })
        .strict()
        .parse(ctx.request.body || {});
      const hook = body.settings?.outgoingWebhook;
      if (hook && typeof hook === 'object' && hook.url && !core().ctx.config.outgoingWebhooks.allowPrivateHosts) {
        if (!checkUrl(hook.url).ok) throw new MessageGateError('WEBHOOK_URL_INVALID');
      }
      return core().settings.save(body.settings, body.revision);
    }),
    // The signing secret is shown once; POST keeps it out of caches and logs.
    rotateWebhookSecret: write(() => core().hooksOut.rotateSecret()),
  };
};

// Exposed for tests.
module.exports.listQuery = listQuery;
