'use strict';

/**
 * The message log: who got which message, what it said, whether the contact
 * answered, from which number and what the answer was. Used by the admin
 * (Messages), the Content API (`log-api`) and the `messages` service.
 */
const { T } = require('../store/schema');
const { MessageGateError } = require('../utils/errors');
const { openContent } = require('./message-content');

/** Rows of one export; the caller learns when more matched. */
const EXPORT_LIMIT = 5000;
/** Replies returned with one message. */
const REPLY_LIMIT = 100;
/** Ids per `IN (…)` list, below SQLite's limit of bound parameters. */
const CHUNK = 500;

/**
 * @param {import('./context').CoreContext} ctx
 * @param {{outbox: object, inbound: object, contacts: object, accounts: object}} deps
 */
function createMessageLog(ctx, deps) {
  /**
   * Number and time of the replies per message.
   *
   * @param {number[]} ids - Internal message ids.
   * @returns {Promise<Map<number, {count: number, lastAt: number}>>}
   */
  async function replyStats(ids) {
    const map = new Map();
    for (let i = 0; i < ids.length; i += CHUNK) {
      const rows = await ctx
        .knex(T.inbound)
        .whereIn('reply_to_message_id', ids.slice(i, i + CHUNK))
        .select('reply_to_message_id')
        .count({ total: '*' })
        .max({ last_at: 'received_at' })
        .groupBy('reply_to_message_id');
      for (const r of rows) map.set(r.reply_to_message_id, { count: Number(r.total), lastAt: Number(r.last_at) });
    }
    return map;
  }

  /**
   * Turns message rows into log entries.
   *
   * @param {object[]} rows
   * @param {{revealPhone?: boolean}} [options]
   * @returns {Promise<object[]>}
   */
  async function entries(rows, { revealPhone = false } = {}) {
    const [recipients, accounts, stats] = await Promise.all([
      deps.contacts.recipientsByIds(
        rows.map((r) => r.contact_id),
        { revealPhone }
      ),
      deps.accounts.briefByIds(rows.map((r) => r.account_id)),
      replyStats(rows.map((r) => r.id)),
    ]);
    return rows.map((row) => ({
      ...deps.outbox.toDto(row),
      recipient: recipients.get(row.contact_id) || null,
      account: accounts.get(row.account_id) || null,
      content: openContent(row, ctx.encryptionKey),
      replies: stats.get(row.id) || { count: 0, lastAt: null },
    }));
  }

  return {
    EXPORT_LIMIT,

    /**
     * Paginated log, newest first. Takes the filters of `outbox.list`.
     *
     * @param {object} [query]
     * @param {{revealPhone?: boolean}} [options] - Full phone numbers instead of masked ones.
     * @returns {Promise<{results: object[], pagination: object}>}
     */
    async list(query, options) {
      const { rows, pagination } = await deps.outbox.find(query);
      return { results: await entries(rows, options), pagination };
    },

    /**
     * One message with timeline and, when asked for, the replies to it.
     *
     * @param {string} documentId
     * @param {{revealPhone?: boolean, withReplies?: boolean}} [options]
     * @returns {Promise<object>}
     * @throws {MessageGateError} NOT_FOUND
     */
    async get(documentId, { revealPhone = false, withReplies = true } = {}) {
      const row = await deps.outbox.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      const [detail, [entry]] = await Promise.all([deps.outbox.detail(documentId), entries([row], { revealPhone })]);
      return {
        ...detail,
        ...entry,
        replies: {
          ...entry.replies,
          ...(withReplies ? { items: await deps.inbound.repliesTo(row.id, { revealPhone, limit: REPLY_LIMIT }) } : {}),
        },
      };
    },

    /**
     * Every matching message for a file export (at most `EXPORT_LIMIT`).
     *
     * @param {object} query - Filters of `list`; paging is ignored.
     * @param {{revealPhone?: boolean, withReplies?: boolean}} [options]
     * @returns {Promise<{results: object[], total: number, truncated: boolean}>}
     */
    async export(query, { revealPhone = false, withReplies = false } = {}) {
      const { rows, total } = await deps.outbox.findAll(query, EXPORT_LIMIT);
      const results = [];
      for (let i = 0; i < rows.length; i += CHUNK)
        results.push(...(await entries(rows.slice(i, i + CHUNK), { revealPhone })));
      if (withReplies) {
        const last = await deps.inbound.lastReplies(rows.map((r) => r.id));
        rows.forEach((row, i) => {
          results[i].replies.lastText = last.get(row.id) ?? null;
        });
      }
      return { results, total, truncated: total > rows.length };
    },
  };
}

module.exports = { createMessageLog, EXPORT_LIMIT, CHUNK };
