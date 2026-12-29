'use strict';

/**
 * Answers without a button payload: a number typed as an SMS ("1"), a vote in
 * a Telegram poll and an entry of a WhatsApp list that Twilio reports only by
 * its title. All are mapped to the payload that a tap on a
 * button of another channel returns, so code and inbox see one kind of
 * answer everywhere: `kind: 'button'` with `buttonPayload` and `buttonTitle`.
 *
 * The answers a message offers are stored with the message
 * (`answers_sealed`), so later edits of the template cannot change what "1"
 * meant when it was sent.
 */
const { T } = require('../store/schema');

/** Provider clocks and ours may differ a little. */
const CLOCK_SKEW_MS = 5 * 60_000;

/** @param {string} text @returns {string} Lower case, single spaces, no closing punctuation. */
const plain = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^["'(\s]+|["').,!?\s]+$/g, '');

/**
 * Reads the chosen options out of a typed answer. Everything that is not
 * clearly an answer stays an ordinary text.
 *
 * @param {string} text - For example `1`, `1.`, `(1)`, `#1`, `1️⃣`, `1 Yes`, `Yes` or, with several answers, `1, 3`.
 * @param {{multiple?: boolean, options: Array<{title: string, payload: string}>}} answers
 * @returns {number[]} Indexes of the options, empty when it is no answer.
 */
function chosen(text, answers) {
  // A keycap digit is the digit followed by U+FE0F and U+20E3.
  const value = String(text || '')
    .normalize('NFKC')
    .replace(/[\uFE0F\u20E3]/g, '')
    .trim();
  if (!value || value.length > 80) return [];
  const { options } = answers;
  const titled = options.findIndex((option) => plain(option.title) === plain(value));
  if (titled >= 0) return [titled];
  const valid = (n) => Number.isInteger(n) && n >= 1 && n <= options.length;

  const single = /^[(#\s]*(\d{1,2})\s*[).:]*\s*(.*)$/s.exec(value);
  if (!single) return [];
  const first = Number(single[1]);
  if (!single[2]) return valid(first) ? [first - 1] : [];
  // "1 Yes" counts when number and title belong together.
  if (valid(first) && plain(single[2]).replace(/^[-–:\s]+/, '') === plain(options[first - 1].title)) return [first - 1];

  if (!answers.multiple || !/^[\d\s,;.+&/()#]+$/.test(value)) return [];
  const numbers = [...new Set((value.match(/\d+/g) || []).map(Number))];
  return numbers.every(valid) ? numbers.map((n) => n - 1) : [];
}

/**
 * @param {Array<{title: string, payload: string}>} options - Chosen options.
 * @returns {{kind: 'button', buttonPayload: string, buttonTitle: string}}
 */
const asButton = (options) => ({
  kind: 'button',
  buttonPayload: options.map((o) => o.payload).join(','),
  buttonTitle: options.map((o) => o.title).join(', '),
});

/**
 * @param {import('./context').CoreContext} ctx
 * @param {{settings: object, contacts: object, outbox: object}} deps
 */
function createAnswers(ctx, deps) {
  /**
   * Newest message to a contact that may be answered now.
   *
   * @param {object} contact
   * @param {string[]} channels
   * @param {number} at - When the answer was received.
   * @param {object} filter - `{ question: true }`: only messages that asked something; `{ accountId }`: only from this account.
   * @returns {Promise<object|undefined>}
   */
  async function lastMessage(contact, channels, at, { question = false, accountId = null }) {
    const settings = await deps.settings.get();
    const q = ctx
      .knex(T.messages)
      .where('contact_id', contact.id)
      .whereIn('channel', channels)
      .whereIn('status', ['sent', 'delivered', 'read', 'uncertain'])
      .andWhere('created_at', '>=', at - settings.inbound.replyWindowHours * 3_600_000)
      .andWhere('created_at', '<=', at + CLOCK_SKEW_MS);
    if (question) q.whereNotNull('answers_sealed');
    if (accountId) q.where('account_id', accountId);
    return q.orderBy('id', 'desc').first();
  }

  return {
    /**
     * Answer to the last numbered question sent to this contact.
     *
     * A question may have gone out as an RCS message that the carrier or
     * Twilio delivered as an SMS, so RCS messages count as well.
     *
     * @param {object} contact - Contact row.
     * @param {string} text - Text of the incoming SMS.
     * @param {number} at - When it was received.
     * @returns {Promise<{kind: 'button', buttonPayload: string, buttonTitle: string, replyMessageDocumentId: string, replyMatch: 'recent'}|null>}
     */
    async fromText(contact, text, at) {
      const row = await lastMessage(contact, ['sms', 'rcs'], at, { question: true });
      // "1" always means the newest question, even when it had fewer options.
      const answers = row ? deps.outbox.answersOf(row) : null;
      if (!answers) return null;
      const picked = chosen(text, answers);
      if (!picked.length) return null;
      return {
        ...asButton(picked.map((i) => answers.options[i])),
        replyMessageDocumentId: row.document_id,
        // The number names no message: linked by time, like any SMS answer.
        replyMatch: 'recent',
      };
    },

    /**
     * WhatsApp text through Twilio that is exactly one of the answers
     * offered. Unlike a number in an SMS, a word such as "Yes" can answer any
     * message, so it only counts for the newest one from the number that was
     * written to, or for the one it quotes.
     *
     * @param {object} contact - Contact row.
     * @param {string} text
     * @param {number} at - When it was received.
     * @param {{accountId: number, repliedTo: string|null}} where - Account that was written to; provider id of the
     *   message it quotes, when Twilio names it.
     * @returns {Promise<{kind: 'button', buttonPayload: string, buttonTitle: string, replyMessageDocumentId: string, replyMatch: 'recent'|'quoted'}|null>}
     */
    async fromTitle(contact, text, at, { accountId, repliedTo }) {
      const quoted = repliedTo
        ? await ctx.knex(T.messages).where({ provider_message_id: repliedTo, contact_id: contact.id }).first()
        : null;
      const row = quoted || (await lastMessage(contact, ['whatsapp'], at, { accountId }));
      const answers = row ? deps.outbox.answersOf(row) : null;
      const option = answers?.options.find((o) => plain(o.title) === plain(text));
      if (!option) return null;
      return {
        ...asButton([option]),
        replyMessageDocumentId: row.document_id,
        replyMatch: quoted ? 'quoted' : 'recent',
      };
    },

    /**
     * Vote in a poll this plugin sent. Telegram names the poll and the voter,
     * not the chat (https://core.telegram.org/bots/api#pollanswer); in a
     * private chat the chat id is the user id.
     *
     * @param {object} account - Telegram account row.
     * @param {{poll_id?: string, user?: {id?: number}, option_ids?: number[]}} vote - PollAnswer.
     * @returns {Promise<{contact: object, key: string, input: object}|null>} Null for a poll or person we do not know, or a withdrawn vote.
     */
    async fromPoll(account, vote) {
      const picked = Array.isArray(vote?.option_ids) ? vote.option_ids.filter(Number.isInteger) : [];
      if (typeof vote?.poll_id !== 'string' || !vote.user?.id || !picked.length) return null;
      const row = await ctx
        .knex(T.messages)
        .where({ channel: 'telegram', provider_ref: vote.poll_id.slice(0, 64), account_id: account.id })
        .first();
      const contact = row && (await deps.contacts.byChatId(String(vote.user.id)));
      if (!contact || contact.id !== row.contact_id) return null;
      const answers = deps.outbox.answersOf(row);
      const options = picked.map((i) => answers?.options[i]).filter(Boolean);
      if (!options.length) return null;
      return {
        contact,
        key: `poll:${vote.poll_id}:${vote.user.id}:${picked.join('-')}`.slice(0, 120),
        input: { ...asButton(options), replyMessageDocumentId: row.document_id, replyMatch: 'quoted' },
      };
    },
  };
}

module.exports = { createAnswers, chosen };
