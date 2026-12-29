'use strict';

/**
 * Aggregates for the analytics page: volume, delivery rate and read rate per
 * channel and template, failures by code. Rates are computed from messages
 * created in the range; read rates are a lower bound on WhatsApp (recipients
 * can switch read receipts off).
 */
const { T } = require('../store/schema');

/**
 * @param {import('./context').CoreContext} ctx
 */
function createAnalytics(ctx) {
  /**
   * @param {object} group
   * @returns {object}
   */
  function rates(group) {
    const sent = Number(group.sent || 0);
    const delivered = Number(group.delivered || 0);
    const read = Number(group.read || 0);
    return {
      ...group,
      replyRate: sent ? Math.round((Number(group.replied || 0) / sent) * 1000) / 10 : null,
      deliveryRate: sent ? Math.round((delivered / sent) * 1000) / 10 : null,
      readRate: delivered ? Math.round((read / delivered) * 1000) / 10 : null,
    };
  }

  /** @returns {object} Subquery with the ids of messages that got a reply. */
  const repliedIds = () => ctx.knex(T.inbound).whereNotNull('reply_to_message_id').distinct('reply_to_message_id');

  return {
    /**
     * How often each template was sent and answered, for the template list.
     *
     * @param {number} [days]
     * @returns {Promise<Map<number, {sent: number, replied: number, lastUsedAt: number}>>} By internal template id.
     */
    async templateUsage(days = 30) {
      const base = () =>
        ctx
          .knex(T.messages)
          .whereNotNull('template_id')
          .whereNotNull('sent_at')
          .andWhere('created_at', '>=', ctx.now() - days * 86_400_000)
          .select('template_id')
          .groupBy('template_id');
      const [sent, replied] = await Promise.all([
        base().count({ total: '*' }).max({ last_at: 'sent_at' }),
        base().count({ total: '*' }).whereIn('id', repliedIds()),
      ]);
      const answers = new Map(replied.map((r) => [r.template_id, Number(r.total)]));
      return new Map(
        sent.map((r) => [
          r.template_id,
          { sent: Number(r.total), replied: answers.get(r.template_id) || 0, lastUsedAt: Number(r.last_at) },
        ])
      );
    },

    /**
     * @param {{from?: number, to?: number}} range
     * @returns {Promise<object>}
     */
    async summary({ from, to } = {}) {
      const end = Number(to) || ctx.now() + 1;
      const start = Number(from) || end - 30 * 86_400_000;
      const base = () => ctx.knex(T.messages).where('created_at', '>=', start).andWhere('created_at', '<', end);
      const sums = (q) =>
        q
          .count({ total: '*' })
          .select(
            ctx.knex.raw('SUM(CASE WHEN sent_at IS NOT NULL THEN 1 ELSE 0 END) as sent_count'),
            ctx.knex.raw('SUM(CASE WHEN delivered_at IS NOT NULL THEN 1 ELSE 0 END) as delivered_count'),
            ctx.knex.raw('SUM(CASE WHEN read_at IS NOT NULL THEN 1 ELSE 0 END) as read_count'),
            ctx.knex.raw("SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed_count"),
            ctx.knex.raw("SUM(CASE WHEN status = 'uncertain' THEN 1 ELSE 0 END) as uncertain_count")
          );
      // Aliases avoid reserved words (READ is reserved in MySQL).
      const num = (row) =>
        Object.fromEntries(
          Object.entries(row).map(([k, v]) => [
            k.replace(/_count$/, ''),
            typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v === null ? 0 : v,
          ])
        );
      // Messages with at least one reply (a separate query: subqueries inside
      // aggregates are not portable).
      const answered = () => base().whereIn('id', repliedIds());
      const [{ total: repliedTotal }] = await answered().count({ total: '*' });
      const repliedBy = async (column) => {
        const rows = await answered().whereNotNull(column).select(column).count({ total: '*' }).groupBy(column);
        return new Map(rows.map((r) => [r[column], Number(r.total)]));
      };
      const repliedByChannel = await repliedBy('channel');
      const repliedByTemplate = await repliedBy('template_key');
      const [totals] = await sums(base());
      const byChannel = await sums(base().select('channel')).groupBy('channel');
      const byTemplate = await sums(base().select('template_key').whereNotNull('template_key'))
        .groupBy('template_key')
        .limit(100);
      const failures = await base()
        .where('status', 'failed')
        .select('error_code')
        .count({ total: '*' })
        .groupBy('error_code')
        .orderBy('total', 'desc')
        .limit(10);
      // Fallback usage: messages created as a fallback of another one.
      const fallbacks = await base()
        .whereNotNull('fallback_of')
        .select('channel')
        .count({ total: '*' })
        .groupBy('channel');
      // Meta pricing category of each sent WhatsApp message (cost estimate).
      const costs = await base()
        .whereNotNull('cost_category')
        .select('cost_category')
        .count({ total: '*' })
        .groupBy('cost_category');
      const queue = await ctx
        .knex(T.messages)
        .whereIn('status', ['queued', 'uncertain', 'held'])
        .select('status')
        .count({ total: '*' })
        .groupBy('status');
      return {
        range: { from: start, to: end },
        totals: rates({ ...num(totals), replied: Number(repliedTotal) }),
        byChannel: byChannel.map((r) => rates({ ...num(r), replied: repliedByChannel.get(r.channel) || 0 })),
        byTemplate: byTemplate.map((r) => rates({ ...num(r), replied: repliedByTemplate.get(r.template_key) || 0 })),
        failures: failures.map((r) => ({ code: r.error_code || 'UNKNOWN', total: Number(r.total) })),
        fallbacks: {
          total: fallbacks.reduce((n, r) => n + Number(r.total), 0),
          byChannel: Object.fromEntries(fallbacks.map((r) => [r.channel, Number(r.total)])),
        },
        costCategories: Object.fromEntries(costs.map((r) => [r.cost_category, Number(r.total)])),
        queue: Object.fromEntries(queue.map((r) => [r.status, Number(r.total)])),
      };
    },
  };
}

module.exports = { createAnalytics };
