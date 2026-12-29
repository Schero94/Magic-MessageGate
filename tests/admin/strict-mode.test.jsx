/**
 * StrictMode checks of every Magic MessageGate admin entry point: the plugin page with its seven
 * sections (messages, inbox list and conversation, templates and the template editor, contacts,
 * accounts, analytics, settings), the homepage widget, and the dialogs the sections open (message
 * details, send message, contact details, number check, account wizard). See harness/index.jsx
 * for what each assertion counts.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { act } from 'react';
import { Route, Routes } from 'react-router-dom';
import { checkStrictEntry, network, permission, renderStrict, settle, snapshotResources } from './harness/index.jsx';
import App from '../../admin/src/pages/App';
import OverviewWidget from '../../admin/src/components/widgets/OverviewWidget';

const require = createRequire(import.meta.url);
const { DEFAULTS } = require('../../server/src/core/settings.js');

const PLUGIN = 'magic-messagegate';
const BASE = `/plugins/${PLUGIN}`;
const API = `/${PLUGIN}`;
const ACTIONS = [
  'accounts.read',
  'accounts.manage',
  'templates.read',
  'templates.manage',
  'templates.submit',
  'messages.read',
  'messages.send',
  'messages.manage',
  'contacts.read',
  'contacts.manage',
  'contacts.export',
  'inbound.read',
  'inbound.manage',
  'analytics.read',
  'settings.read',
  'settings.update',
];
const ALL = ACTIONS.map((action) => permission(`plugin::${PLUGIN}.${action}`));
const NOW = Date.now();
const iso = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString();

/** The plugin page as Strapi mounts it: below `plugins/magic-messagegate/*`. */
const Plugin = () => (
  <Routes>
    <Route path={`${BASE}/*`} element={<App />} />
  </Routes>
);

const pagination = (total) => ({ page: 1, pageSize: 25, total, pageCount: total ? 1 : 0 });

const message = (overrides = {}) => ({
  id: 'msg000000001',
  recipient: { phoneMasked: '+49 151 •••• 0189' },
  channel: 'whatsapp',
  templateKey: 'order_shipped',
  status: 'failed',
  phase: 'done',
  errorCode: '131026',
  hasPayload: true,
  createdAt: iso(30),
  sentAt: iso(29),
  deliveredAt: null,
  readAt: null,
  notAfter: iso(-600),
  attempts: 1,
  maxAttempts: 5,
  transactional: false,
  source: 'api',
  fallbackOf: null,
  fallbacks: [],
  timeline: [
    { type: 'queued', at: iso(30), code: null },
    { type: 'failed', at: iso(29), code: '131026' },
  ],
  ...overrides,
});

const template = (overrides = {}) => ({
  id: 'tpl000000001',
  key: 'order_shipped',
  name: 'Order shipped',
  channel: 'whatsapp',
  language: 'en',
  category: 'UTILITY',
  approvalStatus: 'approved',
  isActive: true,
  version: 1,
  body: 'Hello {{first_name}}, order {{order_id}} is on its way.',
  variables: ['first_name', 'order_id'],
  ...overrides,
});

const contact = (overrides = {}) => ({
  id: 'ct0000000001',
  phoneMasked: '+49 151 •••• 0189',
  locale: 'en',
  telegramLinked: false,
  whatsapp: { reachability: 'unknown' },
  rcs: { capability: 'unknown' },
  consent: { whatsapp: { status: 'granted', at: iso(600) } },
  suppressions: [],
  createdAt: iso(6000),
  ...overrides,
});

const account = (overrides = {}) => ({
  id: 'acc000000001',
  name: 'Support number',
  channel: 'whatsapp',
  provider: 'meta',
  isActive: true,
  isDefault: true,
  priority: 0,
  webhookUrl: 'https://cms.example.test/api/magic-messagegate/webhooks/meta/acc000000001',
  config: { phoneNumberId: '100000000000001', wabaId: '200000000000002' },
  health: { status: 'ok', code: null, at: iso(5) },
  ...overrides,
});

const rate = { total: 10, sent: 10, failed: 1, deliveryRate: 90, readRate: 50 };
const analytics = {
  totals: { ...rate },
  byChannel: [{ channel: 'whatsapp', ...rate }],
  byTemplate: [{ template_key: 'order_shipped', ...rate }],
  failures: [{ code: '131026', total: 1 }],
  fallbacks: { total: 0, byChannel: {} },
  costCategories: {},
  queue: { queued: 0, uncertain: 0 },
};

/**
 * A success toast (Strapi NotificationsProvider, sonner 2.0.7) adds a `visibilitychange` listener
 * to `document` and removes it from `window` (sonner `useIsDocumentHidden`), so every toast leaves
 * one listener behind. Library code, not the plugin.
 */
const TOAST_LISTENER = {
  match: /^listener document:visibilitychange lib:sonner\//,
  reason: 'sonner 2.0.7 (bundled by @strapi/admin) removes its toast listener from the wrong target',
};

/** Routes the plugin page reads on every section (the Inbox tab badge). */
const pageRoutes = () => {
  network.on('GET', `${API}/inbound/unread`, { data: { unread: 2 } });
};

/**
 * Clicks an element inside `act` (Design System buttons and Radix triggers handle `click`;
 * Radix menus also need pointerdown).
 * @param {Element | null | undefined} element - Element.
 */
const click = async (element) => {
  assert.ok(element, 'element to click exists');
  await act(async () => {
    element.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    element.click();
  });
  await settle(4, 10);
};

/**
 * Finds a button by its accessible label or text anywhere in the document (dialogs render in
 * portals).
 * @param {string} label - Label or text.
 * @returns {HTMLElement | null} Button.
 */
const button = (label) =>
  document.querySelector(`button[aria-label="${label}"]`) ||
  [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === label) ||
  null;

/** @param {Array<object>} calls - Recorded calls. @returns {Array<object>} Plugin mutations. */
const mutations = (calls) => calls.filter((call) => call.fromPlugin && call.method !== 'GET');

/**
 * Live (not aborted) requests to one path.
 * @param {Array<object>} calls - Recorded calls.
 * @param {string} pathname - Path without query.
 * @returns {Array<object>} Calls.
 */
const live = (calls, pathname) => calls.filter((call) => call.pathname === pathname && !call.aborted);

test('messages section: StrictMode mount, one live list request, detail and send dialogs', async () => {
  pageRoutes();
  network.on('GET', `${API}/messages`, { data: { results: [message()], pagination: pagination(1) } });
  network.on('GET', `${API}/messages/msg000000001`, { data: message() });
  network.on('GET', `${API}/templates`, { data: [template()] });
  const result = await checkStrictEntry(<Plugin />, {
    path: BASE,
    permissions: ALL,
    async whileMounted() {
      assert.match(document.body.textContent, /\+49 151 •••• 0189/);
      await click(button('Open details: +49 151 •••• 0189'));
      assert.match(document.body.textContent, /Message details/);
      assert.match(document.body.textContent, /Timeline/);
      await click(button('Close'));
      await click(button('Send message'));
      assert.match(document.body.textContent, /Send a message/);
    },
  });
  assert.equal(live(result.mountCalls, `${API}/messages`).length, 1, 'one list request survives');
  assert.equal(live(result.calls, `${API}/messages/msg000000001`).length, 1);
  assert.equal(mutations(result.calls).length, 0, 'no mutation');
});

test('messages: replies with their number, deep link, and the filters in the request', async () => {
  pageRoutes();
  const answered = message({
    status: 'delivered',
    errorCode: null,
    recipient: { id: 'ct0000000001', phone: '+4915123450189', phoneMasked: '+491•••89' },
    account: { id: 'acc000000001', name: 'Support number', sender: '+49301234567' },
    content: { text: 'Order A-1 is on its way.', buttons: ['Thanks'], attachment: null },
    replies: { count: 1, lastAt: iso(2) },
  });
  network.on('GET', `${API}/messages`, { data: { results: [answered], pagination: pagination(1) } });
  network.on('GET', `${API}/templates`, { data: [template()] });
  network.on('GET', `${API}/messages/msg000000001`, {
    data: {
      ...answered,
      replies: {
        count: 1,
        lastAt: iso(2),
        items: [
          {
            id: 'in0000000001',
            kind: 'text',
            text: 'When does it arrive?',
            contact: { phone: '+4915123450189', phoneMasked: '+491•••89' },
            account: { id: 'acc000000001', name: 'Support number', sender: '+49301234567' },
            replyMatch: 'recent',
            receivedAt: iso(2),
          },
        ],
      },
    },
  });
  const result = await checkStrictEntry(<Plugin />, {
    path: `${BASE}?message=msg000000001&replies=yes&template=order_shipped&range=all`,
    permissions: ALL,
    async whileMounted() {
      const text = document.body.textContent;
      assert.match(text, /1 reply/);
      const dialog = document.querySelector('[role="dialog"]').textContent;
      assert.match(dialog, /Order A-1 is on its way\./);
      assert.match(dialog, /Replies \(1\)/);
      assert.match(dialog, /\+4915123450189/);
      assert.match(dialog, /When does it arrive\?/);
      assert.match(dialog, /Matched by time/);
      assert.match(dialog, /Received by Support number \(\+49301234567\)/);
      assert.ok(button('Open conversation'));
      await click(button('Close'));
      assert.equal(document.querySelector('[role="dialog"]'), null, 'closing removes ?message');
    },
  });
  const [list] = live(result.mountCalls, `${API}/messages`);
  const query = new URL(list.path, 'http://localhost').searchParams;
  assert.equal(query.get('replied'), 'true');
  assert.equal(query.get('templateKey'), 'order_shipped');
  assert.equal(query.get('message'), null);
  assert.equal(live(result.calls, `${API}/messages/msg000000001`).length, 1);
});

test('inbox: conversation list, chat, reply and done; StrictMode mount and clean unmount', async () => {
  const at = Date.now() - 60 * 60_000;
  const incoming = {
    id: 'in0000000001',
    direction: 'inbound',
    channel: 'whatsapp',
    kind: 'text',
    text: 'Where is my parcel?',
    status: 'received',
    replyTo: null,
    at,
  };
  const sent = {
    id: 'msg000000001',
    direction: 'outbound',
    channel: 'whatsapp',
    kind: 'template',
    templateKey: 'order_shipped',
    text: 'Order *A-1* is on its way.',
    buttons: ['Thanks'],
    attachment: null,
    status: 'failed',
    errorCode: 'META_131026',
    replyTo: null,
    at: at - 60_000,
  };
  const inboxRoutes = () => {
    pageRoutes();
    network.on('GET', `${API}/conversations`, {
      data: {
        results: [
          {
            contactId: 'ct0000000001',
            contact: { phone: '+4915123450189', phoneMasked: '+491•••89' },
            unread: 2,
            open: 1,
            last: incoming,
          },
        ],
        hasMore: false,
      },
    });
  };
  inboxRoutes();
  const list = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/inbox?show=unread&channel=whatsapp`,
    permissions: ALL,
  });
  assert.match(list.html, /Where is my parcel\?/);
  assert.match(list.html, /\+4915123450189/);
  assert.match(list.html, /2 unread messages/);
  assert.equal(live(list.mountCalls, `${API}/conversations`).length, 1);
  const [listed] = live(list.mountCalls, `${API}/conversations`);
  const query = new URL(listed.path, 'http://localhost').searchParams;
  assert.deepEqual([query.get('unread'), query.get('channel'), query.get('limit')], ['true', 'whatsapp', '30']);

  inboxRoutes();
  network.on('GET', `${API}/conversations/ct0000000001`, {
    data: {
      contactId: 'ct0000000001',
      contact: contact(),
      items: [sent, incoming],
      hasMore: false,
      unreadFrom: 'in0000000001',
      open: 1,
      newestInbound: { id: 'in0000000001', channel: 'whatsapp', at },
      whatsappWindowOpen: true,
      windowClosesAt: at + 24 * 3_600_000,
    },
  });
  const conversation = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/inbox/ct0000000001`,
    permissions: ALL,
    async whileMounted() {
      const log = document.querySelector('section [role="log"]');
      assert.match(log.textContent, /Order A-1 is on its way\..*Not delivered.*New.*Where is my parcel\?/s);
      assert.equal(log.querySelector('a[href*="message=msg000000001"]').textContent, 'Why?');
      const bold = [...log.querySelectorAll('span')].find((node) => node.textContent === 'A-1');
      assert.equal(bold.style.fontWeight, '600', 'WhatsApp markup is shown as WhatsApp shows it');
      assert.equal(document.querySelectorAll('h1').length, 1);
      network.on('POST', `${API}/conversations/ct0000000001/processed`, { data: { processed: 1 } });
      await click(button('Mark as done'));
    },
    allowLeaks: [TOAST_LISTENER],
    allowDuplicateGets: [
      {
        path: `${API}/inbound/unread`,
        reason: 'the tab badge counts again after the conversation load marked its messages read',
      },
      {
        path: `${API}/conversations`,
        reason: 'the list next to the chat loads again for the same reason',
      },
    ],
  });
  const order = conversation.mountCalls.filter((call) => !call.aborted && call.fromPlugin).map((call) => call.pathname);
  // The second badge request follows the conversation load (notifyInboxSeen), not the remount.
  assert.equal(order.lastIndexOf(`${API}/inbound/unread`) > order.indexOf(`${API}/conversations/ct0000000001`), true);
  // Loading the conversation marks it read on the server: one live load, not two.
  assert.equal(live(conversation.mountCalls, `${API}/conversations/ct0000000001`).length, 1);
  const done = conversation.calls.filter((call) => call.pathname === `${API}/conversations/ct0000000001/processed`);
  assert.equal(done.length, 1, 'one POST per click');
  assert.deepEqual(JSON.parse(done[0].body), { upTo: at }, 'only what the admin has seen');
});

test('inbox tab badge: one 30 s poll and one window listener while mounted, none after', async () => {
  pageRoutes();
  network.on('GET', `${API}/messages`, { data: { results: [], pagination: pagination(0) } });
  const before = snapshotResources();
  const handle = await renderStrict(<Plugin />, { path: BASE, permissions: ALL });
  const { resources } = globalThis.__strictHarness;
  const polls = [...resources.intervals.entries()].filter(
    ([id, entry]) => !before.intervals.has(id) && entry.delay === 30_000
  );
  assert.equal(polls.length, 1, 'exactly one unread poll interval');
  const seen = [...resources.listeners.values()].filter(
    (entry) => entry.target === 'window' && entry.type === `${PLUGIN}:inbox-seen`
  );
  assert.equal(seen.length, 1, 'exactly one inbox-seen listener');
  await handle.unmount();
  assert.equal([...resources.intervals.keys()].filter((id) => !before.intervals.has(id)).length, 0);
  assert.equal([...resources.listeners.values()].filter((entry) => entry.type === `${PLUGIN}:inbox-seen`).length, 0);
});

test('templates section and template editor: StrictMode mount and clean unmount', async () => {
  pageRoutes();
  network.on('GET', `${API}/templates`, { data: [template()] });
  const list = await checkStrictEntry(<Plugin />, { path: `${BASE}/templates`, permissions: ALL });
  assert.match(list.html, /order_shipped/);
  assert.equal(live(list.mountCalls, `${API}/templates`).length, 1);

  pageRoutes();
  network.on('GET', `${API}/templates`, { data: [template()] });
  network.on('GET', `${API}/templates/tpl000000001`, { data: template() });
  network.on('GET', `${API}/accounts`, { data: [account()] });
  const editor = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/templates/tpl000000001`,
    permissions: ALL,
  });
  assert.match(editor.html, /order_shipped/);
  assert.equal(live(editor.mountCalls, `${API}/templates/tpl000000001`).length, 1);
  assert.equal(mutations(editor.calls).length, 0);

  pageRoutes();
  network.on('GET', `${API}/accounts`, { data: [account()] });
  const picker = await checkStrictEntry(<Plugin />, { path: `${BASE}/templates/new`, permissions: ALL });
  assert.match(picker.html, /Appointment reminder/);
  assert.match(picker.html, /Start empty/);

  pageRoutes();
  network.on('GET', `${API}/accounts`, { data: [account()] });
  await checkStrictEntry(<Plugin />, {
    path: `${BASE}/templates/new`,
    permissions: ALL,
    async whileMounted() {
      await click(button('Use Appointment reminder'));
      assert.equal(document.querySelector('input[name="key"]').value, 'appointment_reminder');
      assert.match(document.querySelector('textarea').value, /reminder of your appointment/);
      assert.equal(document.querySelector('input[name="message.answers.options.0.title"]').value, 'Confirm');
    },
  });
});

/** Template for all channels: WhatsApp waits for Meta, SMS has a version of its own. */
const composition = (overrides = {}) => ({
  id: 'cmp000000001',
  key: 'order_shipped',
  language: 'en',
  name: 'Order shipped',
  category: 'UTILITY',
  message: {
    text: 'Order {{order_id}} is on its way.',
    answers: {
      kind: 'poll',
      question: 'When does it suit?',
      options: [
        { title: 'Morning', payload: 'morning' },
        { title: 'Evening', payload: 'evening' },
      ],
    },
  },
  variables: [{ name: 'order_id', required: true, example: 'A-1' }],
  channels: ['whatsapp', 'telegram', 'sms'],
  templates: {
    rcs: null,
    whatsapp: { id: 'tpl000000001', approvalStatus: 'DRAFT', rejectionReason: null, isActive: true, linked: true },
    telegram: { id: 'tpl000000002', approvalStatus: 'APPROVED', rejectionReason: null, isActive: true, linked: true },
    sms: { id: 'tpl000000003', approvalStatus: 'APPROVED', rejectionReason: null, isActive: true, linked: false },
  },
  version: 3,
  isActive: true,
  sendUrl: 'https://cms.example.test/api/magic-messagegate/messages',
  ...overrides,
});

test('template for all channels: state per channel, preview tabs, a save, and no request for an invalid form', async () => {
  const setup = () => {
    pageRoutes();
    network.on('GET', `${API}/templates`, { data: [] });
    network.on('GET', `${API}/compositions/cmp000000001`, { data: composition() });
    network.on('GET', `${API}/accounts`, { data: [account()] });
  };
  setup();
  network.on('PUT', `${API}/compositions/cmp000000001`, {
    data: composition({ version: 4, name: 'Parcel on its way', sendUrl: undefined }),
  });
  const result = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/templates/message/cmp000000001`,
    permissions: ALL,
    async whileMounted() {
      const text = document.body.textContent;
      assert.equal(document.querySelectorAll('h1').length, 1);
      assert.match(text, /Ready on 2 of 3 channels/);
      assert.match(text, /Has a version of its own\./);
      assert.ok(button('Submit to Meta'));
      const tabs = () => [...document.querySelectorAll('[role="tab"]')].map((node) => node.textContent);
      assert.deepEqual(tabs(), ['WhatsApp', 'Telegram', 'SMS'], 'only the chosen channels, in sending order');
      const tab = (label) => [...document.querySelectorAll('[role="tab"]')].find((n) => n.textContent === label);
      const panel = () => document.querySelector('[role="tabpanel"][data-state="active"]').textContent;
      const open = async (label) => {
        await act(async () => {
          tab(label).dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
          tab(label).focus();
        });
        await settle(4, 10);
      };
      await open('Telegram');
      assert.match(panel(), /When does it suit\?.*Poll, one answer/s);
      await open('SMS');
      assert.match(panel(), /1 Morning\n2 Evening/);
      assert.match(panel(), /The answers are numbered/);

      // An emptied name is refused before the request and gets the focus.
      const setValue = async (name, value) => {
        const input = document.querySelector(`[name="${name}"]`);
        const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value');
        await act(async () => {
          set.call(input, value);
          input.dispatchEvent(new window.Event('input', { bubbles: true }));
        });
      };
      await setValue('name', '');
      await click(button('Save'));
      assert.equal(document.querySelector('input[name="name"]').getAttribute('aria-invalid'), 'true');
      await setValue('name', 'Parcel on its way');
      await click(button('Save'));
      assert.equal(document.querySelector('h1').textContent, 'Parcel on its way', 'the saved state stays');
      assert.equal(document.querySelector('input[name="name"]').value, 'Parcel on its way');
      assert.equal(button('Save').disabled || button('Save').getAttribute('aria-disabled') === 'true', true);
    },
    allowLeaks: [TOAST_LISTENER],
  });
  assert.equal(live(result.mountCalls, `${API}/compositions/cmp000000001`).length, 1);
  const saves = mutations(result.calls);
  assert.equal(saves.length, 1, 'the invalid form sent nothing');
  const body = JSON.parse(saves[0].body);
  assert.equal(body.name, 'Parcel on its way');
  assert.deepEqual(body.channels, ['whatsapp', 'telegram', 'sms']);
  assert.equal(body.replace, undefined, 'a version of its own is only replaced after a confirmation');

  setup();
  await checkStrictEntry(<Plugin />, {
    path: `${BASE}/templates/message/cmp000000001`,
    permissions: ALL.filter((p) => !/templates\.(manage|submit)/.test(p.action)),
    async whileMounted() {
      assert.equal(button('Save'), null);
      assert.equal(button('Submit to Meta'), null);
      assert.equal(button('Replace'), null);
      assert.equal(document.querySelector('[name="message.text"]').disabled, true);
    },
  });
});

test('a template for one channel becomes one for all channels under the same key', async () => {
  pageRoutes();
  network.on('GET', `${API}/templates`, { data: [] });
  network.on('GET', `${API}/templates/tpl000000001`, {
    data: template({ approvalStatus: 'APPROVED', content: { body: 'Hello {{first_name}}' } }),
  });
  await checkStrictEntry(<Plugin />, {
    path: `${BASE}/templates/new?channel=all&from=tpl000000001`,
    permissions: ALL,
    async whileMounted() {
      assert.equal(document.querySelector('input[name="key"]').value, 'order_shipped');
      assert.match(document.querySelector('[name="message.text"]').value, /Hello \{\{first_name\}\}/);
      assert.match(document.body.textContent, /The template for WhatsApp stays as it is/);
      assert.equal(document.querySelectorAll('[role="tab"]').length, 4);
    },
  });
});

test('template copy and new version start from the source template', async () => {
  const source = template({ approvalStatus: 'APPROVED', content: { body: 'Hello {{first_name}}' } });
  const setup = () => {
    pageRoutes();
    network.on('GET', `${API}/templates`, { data: [source] });
    network.on('GET', `${API}/templates/tpl000000001`, { data: source });
    network.on('GET', `${API}/accounts`, { data: [account()] });
  };
  setup();
  await checkStrictEntry(<Plugin />, {
    path: `${BASE}/templates/new?from=tpl000000001`,
    permissions: ALL,
    async whileMounted() {
      assert.equal(document.querySelector('input[name="name"]').value, 'Copy of Order shipped');
      assert.equal(document.querySelector('input[name="key"]').value, 'order_shipped_copy');
    },
  });
  setup();
  const version = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/templates/new?from=tpl000000001&as=variant`,
    permissions: ALL,
    async whileMounted() {
      const key = document.querySelector('input[name="key"]');
      assert.equal(key.value, 'order_shipped');
      assert.equal(key.disabled, true);
      // Same channel and language as the source: refused before the request.
      await click(button('Save'));
      assert.match(document.body.textContent, /This key already has a version for this channel and language\./);
    },
    allowLeaks: [TOAST_LISTENER],
  });
  assert.equal(mutations(version.calls).length, 0);
});

test('template editor: a created template opens without asking to leave the page', async () => {
  pageRoutes();
  const created = template({ id: 'tpl000000009', name: 'Order shipped', approvalStatus: 'APPROVED' });
  network.on('GET', `${API}/templates`, { data: [created] });
  network.on('GET', `${API}/templates/tpl000000009`, { data: created });
  network.on('GET', `${API}/accounts`, { data: [account()] });
  network.on('POST', `${API}/templates`, { data: created });
  const result = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/templates/new?starter=order_shipped&channel=whatsapp&language=en`,
    permissions: ALL,
    async whileMounted() {
      await click(button('Save'));
      assert.doesNotMatch(document.body.textContent, /leave this page/i);
      assert.equal(document.querySelector('h1').textContent, 'Order shipped');
      assert.ok(button('Send a test'), 'the saved template is open');
      // The open template is the source of the version, not the version itself.
      await click(document.querySelector('a[href*="as=variant"]'));
      assert.equal(document.querySelector('h1').textContent, 'New version of Order shipped');
      assert.equal(button('Send a test'), null);
      assert.equal(document.querySelector('input[name="key"]').disabled, true);
    },
    allowLeaks: [TOAST_LISTENER],
  });
  assert.equal(mutations(result.calls).length, 1);
});

test('contacts section: contact details and number check dialogs', async () => {
  pageRoutes();
  network.on('GET', `${API}/contacts`, { data: { results: [contact()], pagination: pagination(1) } });
  network.on('GET', `${API}/contacts/ct0000000001`, { data: contact() });
  network.on('GET', `${API}/lookup/budget`, { data: { used: 3, limit: 500, remaining: 497 } });
  const result = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/contacts`,
    permissions: ALL,
    async whileMounted() {
      assert.match(document.body.textContent, /\+49 151 •••• 0189/);
      await click(button('Open contact: +49 151 •••• 0189'));
      assert.ok(document.querySelector('[role="dialog"]'), 'contact dialog is open');
      await click(button('Close'));
      await click(button('Check a number'));
      assert.equal(document.querySelectorAll('[role="dialog"] h2').length, 1);
    },
  });
  assert.equal(live(result.mountCalls, `${API}/contacts`).length, 1);
  assert.equal(live(result.calls, `${API}/contacts/ct0000000001`).length, 1);
  assert.equal(mutations(result.calls).length, 0);
});

test('accounts section: account cards and the connect wizard', async () => {
  pageRoutes();
  network.on('GET', `${API}/accounts`, { data: [account()] });
  network.on('GET', `${API}/accounts/embedded-signup`, {
    data: { enabled: false, appId: null, configId: null, graphVersion: 'v24.0' },
  });
  const result = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/accounts`,
    permissions: ALL,
    async whileMounted() {
      assert.match(document.body.textContent, /Support number/);
      await click(button('Connect a channel'));
    },
  });
  assert.equal(live(result.mountCalls, `${API}/accounts`).length, 1);
  assert.equal(mutations(result.calls).length, 0);
});

test('analytics and settings sections: StrictMode mount and clean unmount', async () => {
  pageRoutes();
  network.on('GET', `${API}/analytics`, { data: analytics });
  const stats = await checkStrictEntry(<Plugin />, { path: `${BASE}/analytics`, permissions: ALL });
  assert.match(stats.html, /order_shipped/);
  assert.equal(live(stats.mountCalls, `${API}/analytics`).length, 1);

  pageRoutes();
  network.on('GET', `${API}/settings`, {
    data: {
      settings: structuredClone(DEFAULTS),
      revision: 3,
      magicMailInstalled: false,
      sandbox: true,
      webhookSecretSet: false,
      publicUrl: 'https://cms.example.test',
      embeddedSignup: { enabled: false },
    },
  });
  network.on('GET', `${API}/accounts`, { data: [account()] });
  network.on('GET', `${API}/lookup/budget`, { data: { used: 3, limit: 500, remaining: 497 } });
  network.on('PUT', `${API}/settings`, (call) => ({
    data: { value: call.json().settings, revision: call.json().revision + 1 },
  }));
  const settings = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/settings`,
    permissions: ALL,
    async whileMounted() {
      await click(document.querySelector('input[name="requireConsent"]'));
      await click(button('Save'));
    },
    allowLeaks: [TOAST_LISTENER],
  });
  assert.equal(live(settings.mountCalls, `${API}/settings`).length, 1);
  const saves = mutations(settings.calls);
  assert.equal(saves.length, 1, 'one PUT per save');
  assert.deepEqual(JSON.parse(saves[0].body), {
    settings: { ...structuredClone(DEFAULTS), requireConsent: false },
    revision: 3,
  });
});

test('plugin page: no permission and unknown section mount without section requests', async () => {
  const none = await checkStrictEntry(<Plugin />, { path: BASE, permissions: [] });
  assert.equal(none.mountCalls.filter((call) => call.fromPlugin).length, 0);

  pageRoutes();
  const unknown = await checkStrictEntry(<Plugin />, { path: `${BASE}/unknown`, permissions: ALL });
  assert.equal(
    unknown.mountCalls.filter((call) => call.fromPlugin && call.pathname !== `${API}/inbound/unread`).length,
    0
  );
});

test('homepage widget: data, empty and error states', async () => {
  network.on('GET', `${API}/analytics`, { data: analytics });
  const full = await checkStrictEntry(<OverviewWidget />, { permissions: ALL });
  assert.match(full.html, /Messages today/);
  assert.equal(live(full.mountCalls, `${API}/analytics`).length, 1);

  network.on('GET', `${API}/analytics`, { data: { ...analytics, totals: { ...rate, total: 0 } } });
  const empty = await checkStrictEntry(<OverviewWidget />, { permissions: ALL });
  assert.match(empty.html, /No messages sent today/);

  network.on('GET', `${API}/analytics`, { status: 500, body: { error: { status: 500 } } });
  const failed = await checkStrictEntry(<OverviewWidget />, { permissions: ALL });
  assert.match(failed.html, /could not be loaded/);
});
