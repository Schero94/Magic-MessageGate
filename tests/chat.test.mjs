/** 1.6: the chat view of a conversation (pure helpers of the admin). */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  avatarText,
  chatRows,
  conversationParams,
  daysAgo,
  deliveryMark,
  isMixed,
  isSending,
  mergePages,
} from '../admin/src/utils/chat.mjs';

const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const from = (id, time, extra = {}) => ({ id, direction: 'inbound', channel: 'whatsapp', at: time, ...extra });
const ours = (id, time, extra = {}) => ({
  id,
  direction: 'outbound',
  channel: 'whatsapp',
  status: 'read',
  at: time,
  ...extra,
});
const ids = (state) => state.items.map((i) => i.id).join(' ');

test('logged WhatsApp texts lose their markup in lists; other channels stay as they are', async () => {
  const { plainMessage } = await import('../admin/src/utils/inbox.mjs');
  assert.equal(plainMessage({ channel: 'whatsapp', text: 'Does *Monday* suit _you_?' }), 'Does Monday suit you?');
  assert.equal(plainMessage({ channel: 'sms', text: '2 * 3 * 4' }), '2 * 3 * 4');
  assert.equal(plainMessage({ channel: 'whatsapp', text: null }), null);
});

test('chat: days, groups and the marker above the first unread message', () => {
  const rows = chatRows(
    [
      from('a', at(27, 10)),
      from('b', at(27, 10, 2)),
      ours('c', at(27, 10, 3)),
      from('d', at(28, 9)),
      from('e', at(28, 9, 1)),
    ],
    { unreadFrom: 'e' }
  );
  assert.deepEqual(
    rows.map((r) => (r.type === 'message' ? `${r.item.id}${r.first ? '<' : ''}${r.last ? '>' : ''}` : r.type)),
    ['day', 'a<', 'b>', 'c<>', 'day', 'd<>', 'unread', 'e<>']
  );
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length, 'unique keys');
  // A different state or channel, or a pause, ends a group: its line below would be wrong otherwise.
  const apart = (a, b) => chatRows([a, b]).filter((r) => r.type === 'message' && r.last).length === 2;
  assert.ok(apart(ours('a', at(27, 10)), ours('b', at(27, 10, 1), { status: 'failed' })));
  assert.ok(apart(from('a', at(27, 10)), from('b', at(27, 10, 1), { channel: 'sms' })));
  assert.ok(apart(from('a', at(27, 10)), from('b', at(27, 10, 9))));
  assert.deepEqual(chatRows([]), []);
});

test('chat: pages are merged without gaps, repeats or lost states', () => {
  const first = { items: [from('c', 3), ours('d', 4, { status: 'sent' })], hasMore: true };
  let state = mergePages(null, first);
  state = mergePages(state, { items: [from('a', 1), from('b', 2), from('c', 3)], hasMore: false }, { older: true });
  assert.equal(ids(state), 'a b c d');
  assert.equal(state.hasMore, false);
  state = mergePages(state, { items: [ours('d', 4, { status: 'read' }), from('e', 5)], hasMore: true });
  assert.equal(ids(state), 'a b c d e');
  assert.equal(state.items[3].status, 'read', 'the newest page refreshes the delivery state');
  assert.equal(state.hasMore, false, 'the start of the conversation is still known');
  // So much came in that the pages no longer touch: start over instead of hiding a gap.
  const later = mergePages(state, { items: [from('x', 90), from('y', 91)], hasMore: true });
  assert.equal(ids(later), 'x y');
  assert.equal(later.hasMore, true);
  assert.equal(ids(mergePages({ items: [], hasMore: false }, first)), 'c d');
  // Inbound and outbound ids come from different tables.
  assert.equal(
    mergePages({ items: [from('1', 1)], hasMore: false }, { items: [from('1', 1), ours('1', 2)], hasMore: false }).items
      .length,
    2
  );
});

test('chat: marks, avatar, filters and small helpers', () => {
  assert.deepEqual(['pending', 'sent', 'delivered', 'read', 'failed', 'uncertain', 'expired'].map(deliveryMark), [
    'clock',
    'check',
    'double',
    'read',
    'error',
    'warning',
    'warning',
  ]);
  assert.equal(avatarText('+4915123456789'), '89');
  assert.equal(avatarText('+491•••89'), '89');
  assert.equal(avatarText('@anna.s'), 'AN');
  assert.equal(avatarText(null), '');
  assert.equal(isMixed([from('a', 1), ours('b', 2)]), false);
  assert.equal(isMixed([from('a', 1), ours('b', 2, { channel: 'sms' })]), true);
  assert.equal(isSending([ours('a', 1000, { status: 'pending' })], 2000), true);
  assert.equal(isSending([ours('a', 1000, { status: 'pending' })], 100_000), false, 'waiting for a later try');
  assert.equal(isSending([ours('a', 1000, { status: 'sent' }), from('b', 1500)], 2000), false);
  assert.equal(daysAgo(at(28, 23, 59), at(29, 0, 1)), 1);
  assert.equal(daysAgo(at(29, 0, 1), at(29, 23)), 0);
  // The night with 23 hours in Europe still is one day.
  assert.equal(daysAgo(new Date(2026, 2, 28, 12).getTime(), new Date(2026, 2, 29, 12).getTime()), 1);
  assert.deepEqual(conversationParams({ show: 'unread', channel: 'sms', phone: '+49 1' }, 30), {
    limit: 30,
    unread: 'true',
    channel: 'sms',
    phone: '+49 1',
  });
  assert.deepEqual(conversationParams({ show: 'open', channel: 'all' }, 60), { limit: 60, open: 'true' });
});
