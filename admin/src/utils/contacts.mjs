/**
 * Pure helpers for the contact views.
 */

/**
 * Latest activity of a contact (inbound message, delivery or read receipt).
 *
 * @param {{lastActivity?: {inboundAt?: number|null, deliveredAt?: number|null, readAt?: number|null}}} contact - DTO.
 * @returns {number | null} Epoch milliseconds.
 */
export function lastActivityAt(contact) {
  const a = contact?.lastActivity || {};
  const times = [a.inboundAt, a.deliveredAt, a.readAt].map(Number).filter((n) => Number.isFinite(n) && n > 0);
  return times.length ? Math.max(...times) : null;
}

/**
 * Whether a channel is usable for the contact: consent, suppression and
 * reachability combined into one state for the UI.
 *
 * @param {object} contact - Contact DTO.
 * @param {'whatsapp' | 'telegram' | 'sms'} channel - Channel.
 * @param {boolean} requireConsent - Settings flag.
 * @returns {'ok' | 'noConsent' | 'blocked' | 'unreachable' | 'notLinked'} State.
 */
export function channelState(contact, channel, requireConsent = true) {
  const now = Date.now();
  if ((contact.suppressions || []).some((s) => s.channel === channel && (!s.until || s.until > now))) return 'blocked';
  if (channel === 'whatsapp' && contact.whatsapp?.reachability === 'unreachable') return 'unreachable';
  if (channel === 'telegram' && !contact.telegramLinked) return 'notLinked';
  if (requireConsent && contact.consent?.[channel]?.status !== 'granted') return 'noConsent';
  return 'ok';
}

/**
 * File name for a GDPR export.
 *
 * @param {{id: string}} contact - DTO.
 * @param {number} [now] - Epoch milliseconds.
 * @returns {string} File name.
 */
export function exportFileName(contact, now = Date.now()) {
  return `messagegate-contact-${contact.id}-${new Date(now).toISOString().slice(0, 10)}.json`;
}

/**
 * How a contact is identified. Since 1.4 a WhatsApp user can be known only
 * by a username or a business-scoped user ID (BSUID), without a phone number.
 *
 * @param {{phoneMasked?: string|null, waHandle?: string|null} | null | undefined} contact - Contact or recipient DTO.
 * @returns {'phone' | 'username' | 'userId' | 'unknown'} Kind.
 */
export function contactKind(contact) {
  if (contact?.phoneMasked) return 'phone';
  if (contact?.waHandle) return String(contact.waHandle).startsWith('@') ? 'username' : 'userId';
  return 'unknown';
}

/**
 * How a contact is named in message lists: the full number when the server
 * sent it (admins who may read contacts), else the masked one, else the
 * WhatsApp handle.
 *
 * @param {{phone?: string | null, phoneMasked?: string | null, waHandle?: string | null} | null | undefined} contact - Contact or recipient DTO.
 * @returns {string | null} Name, null when nothing is known.
 */
export function contactName(contact) {
  return contact?.phone || contact?.phoneMasked || contact?.waHandle || null;
}

/**
 * The phone number a list is filtered by, as typed. The admin writes query
 * values unencoded, so the leading `+` of a number is read back from the
 * address bar as a space.
 *
 * @param {unknown} value - `phone` from the URL query.
 * @returns {string} Number, empty without a filter.
 */
export function phoneFilter(value) {
  return typeof value === 'string' ? value.replace(/^ /, '+') : '';
}
