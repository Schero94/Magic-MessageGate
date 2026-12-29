'use strict';

/**
 * Approvals of a WhatsApp template per provider.
 *
 * Meta's answer is stored in the template's own columns, as before. Twilio
 * keeps its own copy of a template and gets its own approval, so the column
 * `approvals` holds one entry per Twilio account:
 * `{ "twilio:AC…": { id, of, status, reason, order, mediaBase, at, checkedAt } }`.
 * `of` identifies the content that was handed in: an entry for another text
 * never counts, whoever changed the template.
 */
const crypto = require('node:crypto');
const { T } = require('../store/schema');
const { affected } = require('../store/coordination');
const { parseJson } = require('./context');

/** Template statuses that can be sent (Meta FLAGGED templates still send). */
const SENDABLE = ['APPROVED', 'FLAGGED'];

/** From "can be sent" to "nothing yet": the status shown for the template as a whole. */
const BEST_FIRST = ['APPROVED', 'FLAGGED', 'PENDING', 'IN_APPEAL', 'PAUSED', 'REJECTED', 'DISABLED', 'DELETED'];
const rank = (status) => (BEST_FIRST.includes(status) ? BEST_FIRST.indexOf(status) : BEST_FIRST.length);

/** @param {string} accountSid @returns {string} Key of a Twilio account in `approvals`. */
const twilioKey = (accountSid) => `twilio:${accountSid}`;

/**
 * What a provider stores and approves. The answers are our own notes on the
 * buttons and the text (list label, way back from "1"), so changing only them
 * must not cost an approval.
 *
 * @param {object} content
 * @returns {object}
 */
const reviewed = ({ answers: _answers, ...content }) => content;

/** @param {object} row - Template row. @returns {string} Identifies what a provider would review. */
const fingerprint = (row) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify([row.category, reviewed(parseJson(row.content, {}))]))
    .digest('hex')
    .slice(0, 32);

/**
 * @param {object} row - Template row.
 * @returns {Record<string, {id: string, status: string, reason: string|null, order: string[], mediaBase: string|null, at: number, checkedAt: number}>}
 */
function remoteOf(row) {
  const entries = Object.entries(parseJson(row.approvals, null) || {});
  if (!entries.length) return {};
  const of = fingerprint(row);
  return Object.fromEntries(entries.filter(([, entry]) => entry.of === of));
}

/**
 * What the admin and the API see.
 *
 * @param {object} row - Template row.
 * @returns {{approvalStatus: string, rejectionReason: string|null, approvals?: Array<{provider: string, owner?: string, status: string, reason: string|null, contentSid?: string}>}}
 *   `approvals`: WhatsApp only, one entry per provider that knows the template
 */
function summary(row) {
  const reason = row.rejection_reason || null;
  if (row.channel !== 'whatsapp') return { approvalStatus: row.approval_status, rejectionReason: reason };
  const approvals = Object.entries(remoteOf(row)).map(([key, entry]) => {
    const [provider, owner] = key.split(':');
    return { provider, owner, status: entry.status, reason: entry.reason || null, contentSid: entry.id };
  });
  if (row.approval_status !== 'DRAFT') approvals.unshift({ provider: 'meta', status: row.approval_status, reason });
  const best = [...approvals].sort((a, b) => rank(a.status) - rank(b.status))[0];
  return {
    approvalStatus: best?.status || row.approval_status,
    rejectionReason: best ? best.reason : reason,
    approvals,
  };
}

/**
 * Status of a template at the provider of an account.
 *
 * @param {object} row - Template row.
 * @param {object} account - WhatsApp account row.
 * @param {object} config - Its decrypted config.
 * @returns {string}
 */
const statusAt = (row, account, config) =>
  account.provider === 'meta' ? row.approval_status : remoteOf(row)[twilioKey(config.accountSid)]?.status || 'DRAFT';

/**
 * Changes one entry. Two processes may work on different entries of the same
 * template, so the write only counts when nobody wrote in between. An edit
 * of the text raises the version, and this answer then belongs to the old text.
 *
 * @param {import('./context').CoreContext} ctx
 * @param {number} templateId
 * @param {string} key
 * @param {(entry: object|undefined, row: object) => object|null} change - Returns the new entry, or null to leave it.
 * @returns {Promise<{row: object, before: object|undefined, after: object}|null>} Null when nothing was changed.
 */
async function changeApproval(ctx, templateId, key, change) {
  for (let i = 0; i < 5; i += 1) {
    const row = await ctx.knex(T.templates).where('id', templateId).first();
    if (!row) return null;
    const all = remoteOf(row);
    const after = change(all[key], row);
    if (!after) return null;
    const q = ctx.knex(T.templates).where({ id: row.id, version: row.version });
    if (row.approvals === null || row.approvals === undefined) q.whereNull('approvals');
    else q.where('approvals', row.approvals);
    const changed = all[key]?.status !== after.status;
    const written = await q.update({
      approvals: JSON.stringify({ ...all, [key]: { ...after, of: fingerprint(row) } }),
      ...(changed ? { updated_at: ctx.now() } : {}),
    });
    if (affected(written) === 1) return { row, before: all[key], after };
  }
  return null;
}

module.exports = { SENDABLE, reviewed, twilioKey, remoteOf, summary, statusAt, changeApproval };
