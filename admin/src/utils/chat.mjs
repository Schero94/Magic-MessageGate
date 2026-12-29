/**
 * Chat view of a conversation (pure, testable without a browser): days,
 * groups of messages and the times next to them.
 */

/** Messages of one side within this time form a group with one time below it. */
const GROUP_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

/**
 * Midnight of the day, in the time zone of the browser.
 *
 * @param {number} ms - Epoch milliseconds.
 * @returns {number} Epoch milliseconds.
 */
const startOfDay = (ms) => new Date(ms).setHours(0, 0, 0, 0);

/**
 * How many calendar days ago a time was. Rounded, because a day with a
 * clock change has 23 or 25 hours.
 *
 * @param {number} ms - Epoch milliseconds.
 * @param {number} [now] - Current time.
 * @returns {number} 0 for today, 1 for yesterday.
 */
export const daysAgo = (ms, now = Date.now()) => Math.round((startOfDay(now) - startOfDay(ms)) / DAY_MS);

const sameGroup = (a, b) =>
  Boolean(a && b) &&
  a.direction === b.direction &&
  a.channel === b.channel &&
  (a.direction === 'inbound' || a.status === b.status) &&
  b.at - a.at < GROUP_MS;

/**
 * Turns a conversation into the rows of a chat: a separator per day, a
 * marker above the first unread message, and messages that know whether they
 * start or end a group.
 *
 * @param {object[]} items - Conversation, oldest first.
 * @param {{unreadFrom?: string | null}} [options] - Id of the first message that was unread on opening.
 * @returns {Array<{type: 'day', key: string, at: number} | {type: 'unread', key: string} | {type: 'message', key: string, item: object, first: boolean, last: boolean}>} Rows.
 */
export function chatRows(items, { unreadFrom = null } = {}) {
  const rows = [];
  const broken = (a, b) => !sameGroup(a, b) || startOfDay(a.at) !== startOfDay(b.at) || b.id === unreadFrom;
  items.forEach((item, i) => {
    const before = items[i - 1];
    const after = items[i + 1];
    if (!before || startOfDay(before.at) !== startOfDay(item.at))
      rows.push({ type: 'day', key: `day-${startOfDay(item.at)}`, at: item.at });
    if (unreadFrom && item.id === unreadFrom && item.direction === 'inbound')
      rows.push({ type: 'unread', key: 'unread' });
    rows.push({
      type: 'message',
      key: `${item.direction}-${item.id}`,
      item,
      first: broken(before, item),
      last: broken(item, after),
    });
  });
  return rows;
}

/**
 * Adds a loaded page to the messages the chat already shows. The newest page
 * refreshes the delivery states and appends what is new; an older page goes
 * on top. When so much arrived meanwhile that the newest page no longer
 * touches the known messages, the chat starts over with that page instead of
 * hiding a gap.
 *
 * @param {{items: object[], hasMore: boolean} | null} known - Messages on the screen, oldest first.
 * @param {{items: object[], hasMore: boolean}} page - Page from the server, oldest first.
 * @param {{older?: boolean}} [options] - The page was loaded for older messages.
 * @returns {{items: object[], hasMore: boolean}} All messages, oldest first.
 */
export function mergePages(known, page, { older = false } = {}) {
  const key = (item) => `${item.direction}-${item.id}`;
  const fresh = new Map(page.items.map((item) => [key(item), item]));
  const touches = known?.items.some((item) => fresh.has(key(item)));
  if (!known?.items.length || (!older && !touches && page.hasMore)) return { items: page.items, hasMore: page.hasMore };
  const kept = known.items.map((item) => fresh.get(key(item)) || item);
  const present = new Set(known.items.map(key));
  const added = page.items.filter((item) => !present.has(key(item)));
  const items = (older ? [...added, ...kept] : [...kept, ...added]).sort((a, b) => a.at - b.at);
  return { items, hasMore: older ? page.hasMore : known.hasMore };
}

/**
 * Whether a conversation runs over more than one channel, so each message
 * has to name its own.
 *
 * @param {object[]} items - Conversation.
 * @returns {boolean} More than one channel.
 */
export const isMixed = (items) => new Set(items.map((i) => i.channel)).size > 1;

/**
 * Whether a message of ours was just sent and has no result yet. One that
 * waits longer (quiet hours, a later retry) does not count.
 *
 * @param {object[]} items - Conversation, oldest first.
 * @param {number} [now] - Current time.
 * @returns {boolean} A result is expected any second.
 */
export const isSending = (items, now = Date.now()) =>
  items.some((i) => i.direction === 'outbound' && now - i.at < 60_000 && deliveryMark(i.status) === 'clock');

/**
 * Mark next to a sent message, as messengers show it.
 *
 * @param {string} status - Message status.
 * @returns {'clock' | 'check' | 'double' | 'read' | 'warning' | 'error'} Mark.
 */
export function deliveryMark(status) {
  if (status === 'sent') return 'check';
  if (status === 'delivered') return 'double';
  if (status === 'read') return 'read';
  if (status === 'failed') return 'error';
  return ['uncertain', 'expired', 'discarded'].includes(status) ? 'warning' : 'clock';
}

/**
 * Two digits that stand for a contact in the avatar: the end of the number,
 * or the first letters of a username.
 *
 * @param {string | null} name - Number, masked number or username.
 * @returns {string} Up to two characters.
 */
export function avatarText(name) {
  const text = String(name || '').replace(/^[@+]/, '');
  return /\d{2}$/.test(text) && !/[a-z]/i.test(text) ? text.slice(-2) : text.slice(0, 2).toUpperCase();
}

/**
 * Query parameters for `GET /conversations` from the URL filters.
 *
 * @param {{show?: string, channel?: string, phone?: string}} query - URL query.
 * @param {number} limit - How many conversations.
 * @returns {Record<string, string | number>} API params.
 */
export function conversationParams(query, limit) {
  const params = { limit };
  if (query.show === 'unread') params.unread = 'true';
  if (query.show === 'open') params.open = 'true';
  if (query.channel && query.channel !== 'all') params.channel = query.channel;
  if (query.phone) params.phone = query.phone;
  return params;
}
