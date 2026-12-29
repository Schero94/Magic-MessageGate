'use strict';

/**
 * Buttons, links and lists inside the 24-hour WhatsApp window through
 * Twilio. Meta takes them as part of the message; Twilio wants a Content
 * resource first. One is created per form of message and used again for
 * every message of that form, so only the first one costs a second request.
 */
const { T } = require('../store/schema');
const { windowContent } = require('../adapters/twilio-content');

/**
 * @param {import('./context').CoreContext} ctx
 */
function createWindowContents(ctx) {
  /** Creations under way in this process: many messages of one form may start together. */
  const pending = new Map();

  /**
   * @param {object} config
   * @param {{shape: string, types: object, samples: object}} content
   * @returns {Promise<{ok: boolean, sid: string|null, code: string|null, outcome?: string}>}
   */
  async function create(config, { shape, types, samples }) {
    const key = { provider: 'twilio', owner: config.accountSid, shape };
    const stored = await ctx.knex(T.windowContents).where(key).first();
    if (stored) return { ok: true, sid: stored.remote_id, code: null };
    const adapter = ctx.adapter('twilio');
    const call = { config, settings: ctx.config.providers.twilio || {}, fetchImpl: ctx.fetchImpl };
    const made = await adapter.createContent({
      ...call,
      content: { friendlyName: `mg_window_${shape.slice(0, 12)}`, language: 'en', variables: samples, types },
    });
    if (!made.ok) return made;
    try {
      await ctx.knex(T.windowContents).insert({ ...key, remote_id: made.sid, created_at: ctx.now() });
      return made;
    } catch (error) {
      // Another process was faster: use its resource and remove the double.
      const find = () => ctx.knex(T.windowContents).where(key).first();
      const winner = await find().catch(() => null);
      await adapter.deleteContent({ ...call, sid: made.sid }).catch(() => {});
      if (!winner) throw error;
      return { ok: true, sid: winner.remote_id, code: null };
    }
  }

  return {
    /**
     * @param {object} config - Twilio account.
     * @param {object} payload - Window message with buttons, a link or a list.
     * @returns {Promise<{payload: {contentSid: string, contentVariables: object}, shape: string}|{failed: object}>}
     *   `failed`: a send result; nothing was sent, so trying again is safe
     */
    async prepare(config, payload) {
      const content = windowContent(payload);
      const key = `${config.accountSid}:${content.shape}`;
      if (!pending.has(key))
        pending.set(
          key,
          create(config, content)
            // Nothing was sent yet: the message can be tried again.
            .catch((error) => ({ ok: false, sid: null, code: String(error?.code || 'STORAGE_ERROR') }))
            .finally(() => pending.delete(key))
        );
      const { ok, sid, code, outcome } = await pending.get(key);
      if (ok) return { payload: { contentSid: sid, contentVariables: content.contentVariables }, shape: content.shape };
      return {
        failed: {
          outcome: outcome === 'rejected' ? 'rejected' : 'transient',
          providerMessageId: null,
          code,
          retryAfterMs: null,
          accountProblem: false,
        },
      };
    },

    /**
     * Forgets a resource that was deleted at Twilio, so that the next
     * message creates it again.
     *
     * @param {object} config
     * @param {string} shape
     * @param {string} sid
     * @returns {Promise<void>}
     */
    async forget(config, shape, sid) {
      await ctx
        .knex(T.windowContents)
        .where({ provider: 'twilio', owner: config.accountSid, shape, remote_id: sid })
        .del();
    },
  };
}

module.exports = { createWindowContents };
