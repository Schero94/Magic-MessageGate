/**
 * WhatsApp through Twilio in the admin: the wizard takes over the login of a
 * connected Twilio account, and the template pages show Meta and Twilio side
 * by side and hand a template to the one that is missing.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act } from 'react';
import { Route, Routes } from 'react-router-dom';
import { checkStrictEntry, network, permission, settle } from './harness/index.jsx';
import App from '../../admin/src/pages/App';

const PLUGIN = 'magic-messagegate';
const BASE = `/plugins/${PLUGIN}`;
const API = `/${PLUGIN}`;
const ALL = [
  'accounts.read',
  'accounts.manage',
  'templates.read',
  'templates.manage',
  'templates.submit',
  'messages.read',
  'messages.send',
  'inbound.read',
].map((action) => permission(`plugin::${PLUGIN}.${action}`));
const SID = `AC${'a'.repeat(32)}`;
const TOAST_LISTENER = {
  match: /^listener document:visibilitychange lib:sonner\//,
  reason: 'sonner 2.0.7 (bundled by @strapi/admin) removes its toast listener from the wrong target',
};

/** The plugin page as Strapi mounts it. */
const Plugin = () => (
  <Routes>
    <Route path={`${BASE}/*`} element={<App />} />
  </Routes>
);

const account = (overrides) => ({
  isActive: true,
  isDefault: true,
  priority: 0,
  secretsSet: {},
  health: { status: 'ok', code: null, at: new Date().toISOString() },
  webhookUrl: `https://cms.example.test/api/${PLUGIN}/webhooks/${overrides.provider}/${overrides.id}`,
  ...overrides,
});
const meta = account({
  id: 'acc000000001',
  name: 'Support',
  channel: 'whatsapp',
  provider: 'meta',
  config: { phoneNumberId: '100000000000001', wabaId: '200000000000002' },
});
const sms = account({
  id: 'acc000000002',
  name: 'Shop SMS',
  channel: 'sms',
  provider: 'twilio',
  config: { accountSid: SID, from: '+4930222222' },
  secretsSet: { authToken: true },
});
const whatsapp = account({
  id: 'acc000000003',
  name: 'Shop WhatsApp',
  channel: 'whatsapp',
  provider: 'twilio',
  isDefault: false,
  config: { accountSid: SID, from: '+4930111111' },
  secretsSet: { authToken: true },
  whatsappSender: { webhook: 'set' },
});

/** @param {Element | null | undefined} element - Element to click inside `act`. */
const click = async (element) => {
  assert.ok(element, 'element to click exists');
  await act(async () => {
    element.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    element.click();
  });
  await settle(4, 10);
};
/** @param {string} label - Label or text. @returns {HTMLElement | null} Button. */
const button = (label) =>
  document.querySelector(`button[aria-label="${label}"]`) ||
  [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === label) ||
  null;
/** @param {string} title - Title of a choice. @returns {HTMLElement | undefined} Tile of the first step. */
const tile = (title) =>
  [...document.querySelectorAll('[role="dialog"] button')].find((node) => node.textContent.startsWith(title));
/** @param {string} name - Field name. @returns {HTMLInputElement | null} Input. */
const input = (name) => document.querySelector(`[role="dialog"] input[name="${name}"]`);
/** @param {string} name - Field name. @param {string} value - New value. */
const type = async (name, value) => {
  const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input(name)), 'value');
  await act(async () => {
    set.call(input(name), value);
    input(name).dispatchEvent(new window.Event('input', { bubbles: true }));
  });
};
/** @param {object[]} calls - Recorded calls. @returns {object[]} Changes sent by the plugin. */
const mutations = (calls) => calls.filter((call) => call.fromPlugin && call.method !== 'GET');

test('wizard: a WhatsApp number at Twilio needs only the number when Twilio is connected already', async () => {
  network.on('GET', `${API}/inbound/unread`, { data: { unread: 0 } });
  // Meta was connected without being the default: it must keep the channel all the same.
  network.on('GET', `${API}/accounts`, { data: [{ ...meta, isDefault: false }, sms] });
  network.on('GET', `${API}/accounts/embedded-signup`, { data: { enabled: false } });
  network.on('POST', `${API}/accounts`, { data: whatsapp });
  network.on('PUT', `${API}/accounts/${whatsapp.id}`, { data: whatsapp });
  let tests = 0;
  network.on('POST', `${API}/accounts/${whatsapp.id}/test`, () => {
    tests += 1;
    return tests === 1
      ? { data: { ok: false, code: 'TWILIO_63007' } }
      : { data: { ok: true, info: { sender: { status: 'ONLINE', webhook: 'service' } } } };
  });
  const result = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/accounts`,
    permissions: ALL,
    async whileMounted() {
      await click(button('Connect a channel'));
      assert.ok(tile('WhatsApp with Meta'), 'Meta stays the first choice');
      await click(tile('WhatsApp with Twilio'));
      assert.equal(input('name').value, 'WhatsApp · Twilio');
      assert.match(document.querySelector('[role="dialog"]').textContent, /Same as "Shop SMS"/);
      assert.equal(input('accountSid'), null);
      assert.equal(input('authToken'), null);
      assert.equal(button('Advanced settings'), null);

      await click(button('Connect and test'));
      assert.equal(input('from').getAttribute('aria-invalid'), 'true', 'nothing is sent without a number');
      await type('from', '+4930111111');
      await click(button('Connect and test'));
      assert.match(
        document.querySelector('[role="dialog"] [role="alert"]').textContent,
        /Twilio knows no WhatsApp sender/
      );

      // The new account has a login of its own now: shown, and complete without typing it again.
      await click(button('Correct the credentials'));
      assert.equal(input('accountSid').value, SID);
      assert.equal(input('authToken').value, '');
      assert.match(document.querySelector('[role="dialog"]').textContent, /Stored\. Leave empty to keep it\./);
      await click(button('Save and test'));
      const text = document.querySelector('[role="dialog"]').textContent;
      assert.match(text, /The connection works\./);
      assert.match(text, /Replies need one more step.*Integration > Send a webhook/s);
    },
    allowLeaks: [TOAST_LISTENER],
    allowDuplicateGets: [{ path: `${API}/accounts`, reason: 'the list is read again after each save' }],
  });
  const [created, , updated] = mutations(result.calls);
  assert.deepEqual(JSON.parse(created.body), {
    name: 'WhatsApp · Twilio',
    isDefault: false,
    isActive: true,
    config: { from: '+4930111111' },
    loginFrom: sms.id,
    channel: 'whatsapp',
    provider: 'twilio',
  });
  assert.equal(updated.method, 'PUT');
  assert.deepEqual(JSON.parse(updated.body).config, { accountSid: SID, from: '+4930111111' });
  assert.equal(JSON.parse(updated.body).loginFrom, undefined);
});

const template = (approvals, approvalStatus) => ({
  id: 'tpl000000001',
  key: 'order_shipped',
  name: 'Order shipped',
  channel: 'whatsapp',
  language: 'en',
  category: 'UTILITY',
  approvalStatus,
  rejectionReason: null,
  approvals,
  isActive: true,
  version: 1,
  content: { body: 'Hello {{first_name}}' },
  variables: [{ name: 'first_name', required: true, example: 'Ana' }],
});
const APPROVED_AT_META = { provider: 'meta', status: 'APPROVED', reason: null };

test('template editor: both providers with their state, the missing one is preselected', async () => {
  const setup = (approvals, accounts) => {
    const data = template(approvals, 'APPROVED');
    network.on('GET', `${API}/inbound/unread`, { data: { unread: 0 } });
    network.on('GET', `${API}/templates`, { data: [data] });
    network.on('GET', `${API}/templates/tpl000000001`, { data });
    network.on('GET', `${API}/accounts`, { data: accounts });
  };
  const rejected = { provider: 'twilio', owner: SID, status: 'REJECTED', reason: 'INVALID_FORMAT' };
  setup([APPROVED_AT_META, rejected], [meta, sms, whatsapp]);
  network.on('POST', `${API}/templates/tpl000000001/submit`, {
    status: 502,
    body: {
      data: null,
      error: { status: 502, message: 'x', details: { code: 'PROVIDER_ERROR', reason: 'TWILIO_63040' } },
    },
  });
  const both = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/templates/tpl000000001`,
    permissions: ALL,
    async whileMounted() {
      const list = [...document.querySelectorAll('ul')].find((ul) => /^MetaApproved/.test(ul.textContent));
      assert.equal(list.textContent, 'MetaApprovedTwilioRejected');
      assert.match(document.body.textContent, /Meta rejected this template \(Twilio\)/);
      await click(button('Submit to Meta'));
      const dialog = document.querySelector('[role="alertdialog"]');
      assert.match(dialog.textContent, /Each provider keeps its own copy/);
      assert.match(dialog.querySelector('[role="combobox"]').textContent, /Shop WhatsApp/);
      await click([...dialog.querySelectorAll('button')].find((node) => node.textContent === 'Submit'));
      assert.match(document.body.textContent, /The provider rejected the request: Meta rejected this template\./);
      assert.ok(document.querySelector('[role="alertdialog"]'), 'the dialog stays open after an error');
    },
    allowLeaks: [TOAST_LISTENER],
  });
  const [submit] = mutations(both.calls);
  assert.deepEqual(JSON.parse(submit.body), { accountId: whatsapp.id });

  // One provider: one badge and the short text, as before.
  setup([APPROVED_AT_META], [meta, sms]);
  await checkStrictEntry(<Plugin />, {
    path: `${BASE}/templates/tpl000000001`,
    permissions: ALL,
    async whileMounted() {
      assert.ok(![...document.querySelectorAll('ul')].some((ul) => /^Meta/.test(ul.textContent)));
      await click(button('Submit to Meta'));
      const dialog = document.querySelector('[role="alertdialog"]');
      assert.match(dialog.textContent, /The status updates here by itself\./);
      assert.equal(dialog.querySelector('[role="combobox"]'), null);
    },
  });
});

test('template for all channels: ready through Meta, and Twilio can still be handed in', async () => {
  const data = {
    id: 'cmp000000001',
    key: 'order_shipped',
    language: 'en',
    name: 'Order shipped',
    category: 'UTILITY',
    message: { text: 'Your order is on its way.' },
    variables: [],
    channels: ['whatsapp', 'sms'],
    templates: {
      rcs: null,
      telegram: null,
      whatsapp: {
        id: 'tpl000000001',
        approvalStatus: 'APPROVED',
        rejectionReason: null,
        approvals: [APPROVED_AT_META],
        isActive: true,
        linked: true,
      },
      sms: { id: 'tpl000000002', approvalStatus: 'APPROVED', rejectionReason: null, isActive: true, linked: true },
    },
    version: 1,
    isActive: true,
    sendUrl: `https://cms.example.test/api/${PLUGIN}/messages`,
  };
  network.on('GET', `${API}/inbound/unread`, { data: { unread: 0 } });
  network.on('GET', `${API}/compositions/cmp000000001`, { data });
  network.on('GET', `${API}/accounts`, { data: [meta, sms, whatsapp] });
  network.on('POST', `${API}/templates/tpl000000001/submit`, { data: {} });
  const result = await checkStrictEntry(<Plugin />, {
    path: `${BASE}/templates/message/cmp000000001`,
    permissions: ALL,
    async whileMounted() {
      assert.match(document.body.textContent, /Ready on 2 of 2 channels/);
      assert.match(document.body.textContent, /MetaApprovedTwilioDraft/);
      await click(button('Submit to Meta'));
      const dialog = document.querySelector('[role="alertdialog"]');
      assert.equal(dialog.querySelector('[role="combobox"]'), null, 'only Twilio is left');
      await click([...dialog.querySelectorAll('button')].find((node) => node.textContent === 'Submit'));
    },
    allowLeaks: [TOAST_LISTENER],
    allowDuplicateGets: [
      { path: `${API}/compositions/cmp000000001`, reason: 'the state is read again after handing in' },
    ],
  });
  assert.deepEqual(JSON.parse(mutations(result.calls)[0].body), { accountId: whatsapp.id });
});
