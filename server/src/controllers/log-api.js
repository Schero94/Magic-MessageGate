'use strict';

/**
 * Content API for the message log: to whom messages went, what they said and
 * what came back. The answers contain phone numbers and message texts, so
 * they are a separate controller: Strapi lists `log-api.*` as its own
 * permissions, and a send-only API token cannot read the log. Same caller
 * rule and rate limit as the inbound routes.
 */
const { z } = require('zod');
const { coreFor } = require('../services');
const { handle, sendError } = require('./respond');
const { MessageGateError } = require('../utils/errors');
const { allowedCaller, limited } = require('./content-api');

const docId = z.string().regex(/^[a-z0-9]{6,32}$/);

const listSchema = z
  .object({
    page: z.coerce.number().int().min(1).max(2000).optional(),
    pageSize: z.coerce.number().int().min(1).max(100).optional(),
    status: z
      .enum(['queued', 'held', 'sent', 'delivered', 'read', 'failed', 'uncertain', 'expired', 'discarded'])
      .optional(),
    channel: z.enum(['whatsapp', 'rcs', 'telegram', 'sms']).optional(),
    template: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,119}$/)
      .optional(),
    contactId: docId.optional(),
    // An unencoded "+" arrives as a space.
    phone: z
      .string()
      .max(40)
      .transform((v) => v.replace(/^ (?=\d)/, '+'))
      .optional(),
    replied: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    from: z.coerce.number().int().positive().optional(),
    to: z.coerce.number().int().positive().optional(),
  })
  .strip();

/**
 * Public shape of a log entry (no internal ids).
 *
 * @param {object} m - Entry of `core/message-log.js`.
 * @returns {object}
 */
const entryDto = (m) => ({
  id: m.id,
  status: m.status,
  channel: m.channel,
  templateKey: m.templateKey,
  recipient: m.recipient && {
    contactId: m.recipient.id,
    phone: m.recipient.phone ?? null,
    waHandle: m.recipient.waHandle ?? null,
  },
  account: m.account,
  text: m.content.text,
  buttons: m.content.buttons,
  attachment: m.content.attachment,
  replies: { count: m.replies.count, lastAt: m.replies.lastAt },
  errorCode: m.errorCode,
  source: m.source,
  metadata: m.metadata,
  createdAt: m.createdAt,
  sentAt: m.sentAt,
  deliveredAt: m.deliveredAt,
  readAt: m.readAt,
  failedAt: m.failedAt,
});

module.exports = ({ strapi }) => {
  const core = () => coreFor(strapi);

  /**
   * Caller check and rate limit.
   *
   * @param {object} ctx
   * @returns {Promise<boolean>} true when refused
   */
  const guard = async (ctx) => {
    const c = core();
    if (!allowedCaller(ctx, c.ctx.config)) {
      sendError(ctx, 403, 'FORBIDDEN', 'Use a Strapi API token for the MessageGate Content API');
      return true;
    }
    return limited(c, ctx, 'inbound', c.ctx.config.rateLimits.inboundPerMinute);
  };

  return {
    /** GET /api/magic-messagegate/messages */
    async list(ctx) {
      if (await guard(ctx)) return undefined;
      return handle(
        ctx,
        async () => {
          const { template, ...query } = listSchema.parse(ctx.query || {});
          const { defaultCountry } = await core().settings.get();
          const { results, pagination } = await core().messageLog.list(
            { ...query, templateKey: template, country: defaultCountry },
            { revealPhone: true }
          );
          return { results: results.map(entryDto), pagination };
        },
        strapi
      );
    },

    /** GET /api/magic-messagegate/messages/:id/replies */
    async replies(ctx) {
      if (await guard(ctx)) return undefined;
      return handle(
        ctx,
        async () => {
          const id = docId.safeParse(ctx.params?.id);
          if (!id.success) throw new MessageGateError('NOT_FOUND');
          const message = await core().messageLog.get(id.data, { revealPhone: true });
          return {
            message: entryDto(message),
            // `repliedMessage` would repeat the message for every reply.
            replies: message.replies.items.map(({ repliedMessage: _same, ...reply }) => reply),
          };
        },
        strapi
      );
    },
  };
};
