/**
 * M7 (audit 2026-12-01): Embedded Signup v2 and v3 reached their end of life
 * on 2026-10-15. The wizard launches v5 (`extras: { version: 'v5' }`, no
 * `featureType`, no `sessionInfoVersion`) and reads the WhatsApp Business
 * Account id from v5's `messaging_account_ids` as well as v4's `waba_id`.
 * Docs: https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/version-5
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import {
  SIGNUP_EXTRAS,
  parseSignupMessage,
  useEmbeddedSignup,
  wabaIdOf,
} from '../../admin/src/hooks/useEmbeddedSignup.js';

test('embedded signup: v5 extras without featureType or sessionInfoVersion', () => {
  assert.deepEqual({ ...SIGNUP_EXTRAS }, { version: 'v5' });
});

test('embedded signup: the WABA id comes from v5 messaging_account_ids or v4 waba_id', () => {
  assert.equal(wabaIdOf({ messaging_account_ids: ['3000000003'], primary_waac_ids: [] }), '3000000003');
  assert.equal(wabaIdOf({ waba_id: '3000000004' }), '3000000004');
  assert.equal(wabaIdOf({}), '');
  const parsed = parseSignupMessage({
    origin: 'https://www.facebook.com',
    data: JSON.stringify({
      type: 'WA_EMBEDDED_SIGNUP',
      event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
      data: { phone_number_id: '4000000004', is_on_biz_app: true, messaging_account_ids: ['3000000003'] },
    }),
  });
  assert.equal(parsed.event, 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING');
  assert.equal(wabaIdOf(parsed.data), '3000000003');
});

test('embedded signup: launch sends v5 extras, FB.init uses the server Graph version, v5 session resolves', async () => {
  const calls = { init: null, login: null };
  window.FB = {
    init: (options) => {
      calls.init = options;
    },
    login: (callback, options) => {
      calls.login = options;
      window.dispatchEvent(
        new window.MessageEvent('message', {
          origin: 'https://www.facebook.com',
          data: JSON.stringify({
            type: 'WA_EMBEDDED_SIGNUP',
            event: 'FINISH',
            data: { phone_number_id: '4000000004', is_on_biz_app: false, messaging_account_ids: ['3000000003'] },
          }),
        })
      );
      callback({ authResponse: { code: 'synthetic-code' } });
    },
  };
  let api = null;
  const Probe = () => {
    const hook = useEmbeddedSignup({
      appId: '1000000001',
      configId: '2000000002',
      graphVersion: 'v26.0',
      enabled: true,
    });
    useEffect(() => {
      api = hook;
    });
    return null;
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<Probe />));
  assert.equal(calls.init?.version, 'v26.0');
  const result = await api.launch();
  assert.deepEqual(calls.login.extras, { version: 'v5' });
  assert.equal(result.wabaId, '3000000003');
  assert.equal(result.phoneNumberId, '4000000004');
  await act(async () => root.unmount());
  host.remove();
  delete window.FB;
});
