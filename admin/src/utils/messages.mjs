/**
 * Pure rules for message actions; they mirror server/src/core/outbox.js so
 * the interface only offers actions the server accepts.
 */

/**
 * @param {{status: string, phase?: string, hasPayload?: boolean, notAfter?: number, takenOver?: boolean}} message - Message DTO.
 * @returns {{retry: boolean, discard: boolean, markSent: boolean, retryNeedsConfirm: boolean, retryBlockedBy: null | 'payload'}} Allowed actions.
 */
export function messageActions(message) {
  const retryable = ['failed', 'uncertain', 'expired'].includes(message.status);
  return {
    retry: retryable && message.hasPayload === true,
    retryBlockedBy: retryable && message.hasPayload !== true ? 'payload' : null,
    retryNeedsConfirm: message.status === 'uncertain' || message.takenOver === true,
    discard:
      ['failed', 'uncertain', 'expired'].includes(message.status) ||
      (message.status === 'queued' && message.phase === 'queued'),
    markSent: message.status === 'uncertain',
  };
}

/**
 * Progress steps of a message for the timeline header: sent, delivered, read.
 *
 * @param {{sentAt?: number | null, deliveredAt?: number | null, readAt?: number | null, status: string}} message - DTO.
 * @returns {Array<{key: 'sent' | 'delivered' | 'read', at: number | null, done: boolean}>} Steps.
 */
export function progressSteps(message) {
  return [
    { key: 'sent', at: message.sentAt ?? null },
    { key: 'delivered', at: message.deliveredAt ?? null },
    { key: 'read', at: message.readAt ?? null },
  ].map((step) => ({ ...step, done: Boolean(step.at) }));
}

/** Id of a message in the URL (`?message=…`). */
const MESSAGE_ID = /^[a-z0-9]{6,32}$/;

/**
 * @param {unknown} value - URL parameter.
 * @returns {string | null} A usable message id.
 */
export const messageId = (value) => (MESSAGE_ID.test(String(value || '')) ? String(value) : null);

/**
 * API filters of the message list from the URL query.
 *
 * @param {Record<string, string | undefined>} query - URL query.
 * @param {number} [from] - Start of the chosen period, epoch milliseconds.
 * @returns {Record<string, string | number>} Parameters without paging.
 */
export function messageFilters(query = {}, from) {
  const params = {};
  for (const key of ['status', 'channel', 'phone', 'contactId']) if (query[key]) params[key] = query[key];
  if (query.template) params.templateKey = query.template;
  if (query.replies === 'yes') params.replied = 'true';
  if (query.replies === 'no') params.replied = 'false';
  if (from) params.from = from;
  return params;
}
