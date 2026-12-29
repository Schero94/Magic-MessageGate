'use strict';

/**
 * Templates over the Content API, for services outside Strapi. A controller
 * of its own, so that an API token gets these permissions separately from
 * sending. Accounts and settings are not offered here: they hold credentials
 * and are only changed in the admin or in server code.
 */
const { z } = require('zod');
const { coreFor } = require('../services');
const { handle, sendError } = require('./respond');
const { allowedCaller, bodyOf, limited } = require('./content-api');
const { MessageGateError } = require('../utils/errors');

const documentId = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z0-9]+$/i);

module.exports = ({ strapi }) => {
  /**
   * @param {object} ctx - Koa context.
   * @param {(core: object) => Promise<*>} fn
   * @returns {Promise<void>}
   */
  const run = async (ctx, fn) => {
    const c = coreFor(strapi);
    if (!allowedCaller(ctx, c.ctx.config))
      return sendError(ctx, 403, 'FORBIDDEN', 'Use a Strapi API token for the MessageGate Content API');
    if (await limited(c, ctx, 'templates', c.ctx.config.rateLimits.templatesPerMinute)) return undefined;
    return handle(ctx, () => fn(c), strapi);
  };

  /**
   * Handing a template in is a permission of its own, also as part of `define`.
   *
   * @param {object} ctx
   * @returns {Promise<void>}
   * @throws {MessageGateError} FORBIDDEN
   */
  async function checkSubmit(ctx) {
    try {
      await strapi.auth.verify(ctx.state.auth, { scope: ['plugin::magic-messagegate.template-api.submit'] });
    } catch {
      throw new MessageGateError('FORBIDDEN', 'The API token may not submit templates', { field: 'submit' });
    }
  }

  return {
    /** GET /api/magic-messagegate/templates */
    list: (ctx) =>
      run(ctx, (c) => {
        const filters = z
          .object({
            channel: z.enum(['whatsapp', 'rcs', 'telegram', 'sms']).optional(),
            status: z.string().max(24).optional(),
            search: z.string().max(60).optional(),
          })
          .strict()
          .parse(ctx.query || {});
        return c.templates.list(filters);
      }),

    /** GET /api/magic-messagegate/templates/:id */
    get: (ctx) =>
      run(ctx, async (c) => {
        const row = await c.templates.getRow(documentId.parse(ctx.params?.id));
        if (!row) throw new MessageGateError('NOT_FOUND');
        return c.templates.toDto(row);
      }),

    /** PUT /api/magic-messagegate/templates/:key/:language */
    define: (ctx) =>
      run(ctx, async (c) => {
        const { key, language } = ctx.params || {};
        const body = bodyOf(ctx);
        if (body.submit) await checkSubmit(ctx);
        const result = await c.asCode.defineTemplate({ ...body, key, language });
        if (result.change === 'created') ctx.status = 201;
        return result;
      }),

    /** POST /api/magic-messagegate/templates/:id/submit */
    submit: (ctx) =>
      run(ctx, async (c) => {
        const id = documentId.parse(ctx.params?.id);
        const { accountId } = z.object({ accountId: documentId.optional() }).strict().parse(bodyOf(ctx));
        return c.asCode.submit(id, accountId);
      }),
  };
};
