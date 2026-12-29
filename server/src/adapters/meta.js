'use strict';

/**
 * WhatsApp Cloud API adapter (Meta Graph API, plain HTTPS).
 *
 * Sources (read 2026-11-10):
 * - Messages: https://developers.facebook.com/docs/whatsapp/cloud-api/reference/messages
 *   POST /{version}/{phone-number-id}/messages, Bearer token, response
 *   `messages[0].id` (wamid). No idempotency key exists, so timeouts are
 *   "ambiguous" and never retried automatically.
 * - Templates: https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates/
 *   GET/POST /{version}/{waba-id}/message_templates; status enum APPROVED,
 *   IN_APPEAL, PENDING, REJECTED, PENDING_DELETION, DELETED, DISABLED,
 *   PAUSED, LIMIT_EXCEEDED, ARCHIVED.
 * - Error codes: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
 *
 * Media (read 2026-11-11):
 * - Document/image/video messages: `type` plus `{ link, caption, filename }`
 *   https://developers.facebook.com/docs/whatsapp/cloud-api/messages/document-messages
 * - Template header media at send time: `{type: 'header', parameters: [{type:
 *   'image'|'video'|'document', image|video|document: {link|id}}]}`
 *   https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-media.md
 * - Templates with an IMAGE/VIDEO/DOCUMENT header need `example.header_handle`
 *   from the Resumable Upload API (POST /{app-id}/uploads, then POST
 *   /upload:<id> with `Authorization: OAuth <token>` and `file_offset: 0`,
 *   answer `{ h }`): https://developers.facebook.com/docs/graph-api/guides/upload
 *   and .../whatsapp/templates/components.md
 *
 * Re-checked 2026-11-20 against Meta's official OpenAPI
 * (github.com/facebook/openapi, business-messaging-api_v23.0.yaml at
 * e96a1c9d) and the Graph API
 * versions table (https://developers.facebook.com/docs/graph-api/changelog/versions):
 * v23.0 is available until 2027-10-08. The webhook status enum is sent,
 * delivered, read, failed; `played` is kept as an alias of read.
 *
 * Template pacing (issue #18, read 2026-11-24):
 * - Official OpenAPI v23.0 `MessageResponsePayload.messages[].message_status`
 *   (`MessageStatus`): `accepted` ("accepted by WhatsApp and is being
 *   processed"), `held_for_quality_assessment` ("being held for quality
 *   assessment before delivery"), `paused` ("delivery has been paused").
 * - https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-pacing
 *   Held messages are released when the template's quality turns out good
 *   (then `sent`/`delivered` status webhooks follow), or dropped when it is
 *   paused: each one then gets a `failed` status webhook with code 132015.
 *   If Meta cannot decide in time, held messages are released normally
 *   ("within an hour", 99th percentile).
 * - https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages
 *   `message_status` is only present for template messages that are paced.
 * So a 200 with `held_for_quality_assessment` or `paused` is neither "sent"
 * nor "failed": the adapter reports `held` with a META_* code and the status
 * webhook decides the final state.
 */
const { request } = require('./http');
const { fetchLimited, onHost } = require('../utils/download');

/**
 * Hosts a media URL from GET /{media-id} may point to. Meta documents only
 * that the URL needs the access token and expires after 5 minutes; the host
 * is not documented, so the Meta CDN domains are allowed and nothing else.
 */
const MEDIA_HOSTS = [/(^|\.)fbsbx\.com$/, /(^|\.)fbcdn\.net$/, /(^|\.)whatsapp\.net$/, /(^|\.)facebook\.com$/];

const DEFAULT_BASE = 'https://graph.facebook.com';
/**
 * Graph API version (https://developers.facebook.com/docs/graph-api/changelog/versions,
 * read 2026-12-01): v26.0 released 2026-07-29, newest, no end date yet
 * (v25.0 until 2028-07-29, v23.0 until 2027-10-08). Changes since v23 that
 * touch MessageGate (WhatsApp changelog): from v24.0 status webhooks carry
 * no `conversation` object (MessageGate never read it) and an invalid
 * template list cursor answers 131059. Meta's official OpenAPI is still
 * v23.0; the contract tests keep that spec (docs/contract-tests.md).
 */
const DEFAULT_VERSION = 'v26.0';

/**
 * Meta error codes that mean "throttled or temporarily unavailable, nothing
 * was sent, try later" (error-codes reference, read 2026-12-01):
 * 131016 service temporarily unavailable, 131057 business account in
 * maintenance mode, 133004 server temporarily unavailable.
 */
const TRANSIENT_CODES = new Set([4, 80007, 130429, 131016, 131056, 131057, 133004, 133016]);
/**
 * Error codes that point at the account (token, number, quality). 131048:
 * sending from this number is restricted because of spam reports or low
 * quality; a retry does not help, the owner has to check WhatsApp Manager.
 */
const ACCOUNT_CODES = new Set([0, 3, 10, 190, 200, 131005, 131030, 131031, 131042, 131048, 133010]);
/**
 * This WhatsApp Business Account has no usable copy of the template: unknown
 * (132001), paused (132015) or disabled (132016). Another account may have one.
 */
const TEMPLATE_CODES = new Set([132001, 132015, 132016]);
/**
 * 131049: Meta held back a marketing message "to maintain healthy ecosystem
 * engagement"; Meta advises sending it later. MessageGate retries once the
 * delay is over, inside the message deadline (notAfter), else it fails
 * with META_131049.
 */
const MARKETING_HELD_CODE = 131049;
const MARKETING_RETRY_MS = 6 * 3_600_000;

/**
 * Business-scoped user ID (BSUID): `CC.` plus up to 128 alphanumeric
 * characters, `CC.ENT.` for parent BSUIDs. Sent in `recipient` instead of
 * `to`: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids
 */
const BSUID_RE = /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/;

/**
 * `message_status` values of the send answer that mean "Meta holds the
 * message" (template pacing), with MessageGate's reason code. `accepted`
 * and a missing value are a normal send.
 */
const HELD_STATUS = Object.freeze({
  held_for_quality_assessment: 'META_HELD_FOR_QUALITY_ASSESSMENT',
  paused: 'META_PAUSED',
});

/**
 * Template statuses MessageGate stores. FLAGGED ("received negative
 * feedback and is at risk of being disabled") can still be sent.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/message_template_status_update
 */
const TEMPLATE_STATUSES = Object.freeze([
  'APPROVED',
  'IN_APPEAL',
  'PENDING',
  'REJECTED',
  'PENDING_DELETION',
  'DELETED',
  'DISABLED',
  'PAUSED',
  'LIMIT_EXCEEDED',
  'ARCHIVED',
  'FLAGGED',
]);

/** Statuses a template can be sent with. */
const SENDABLE_TEMPLATE_STATUSES = Object.freeze(['APPROVED', 'FLAGGED']);

/**
 * Webhook events that are not a status of their own: REINSTATED (no longer
 * flagged or disabled), UNARCHIVED ("restored to its previous status") and
 * LOCKED (can no longer be edited). MessageGate re-reads the template from
 * Meta for them, so it does not keep a stale PAUSED, DISABLED or ARCHIVED.
 */
const TEMPLATE_REFRESH_EVENTS = Object.freeze(['REINSTATED', 'UNARCHIVED', 'LOCKED']);

/**
 * @param {object} config - Decrypted account config.
 * @param {object} [settings] - Plugin config `providers.meta`.
 * @returns {{base: string, version: string, headers: Record<string,string>}}
 */
function endpoint(config, settings = {}) {
  return {
    base: settings.baseUrl || DEFAULT_BASE,
    version: config.graphVersion || settings.graphVersion || DEFAULT_VERSION,
    headers: {
      authorization: `Bearer ${config.accessToken}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
  };
}

/**
 * Maps a Graph API error body to an outbox outcome.
 *
 * @param {{outcome: string, json: any, code: string|null, retryAfterMs: number|null}} res
 * @returns {{outcome: string, code: string|null, retryAfterMs: number|null, accountProblem: boolean}}
 */
function classify(res) {
  const metaCode = Number(res.json?.error?.code);
  if (Number.isFinite(metaCode) && res.outcome !== 'accepted') {
    const code = `META_${metaCode}`;
    if (TRANSIENT_CODES.has(metaCode)) {
      return { outcome: 'transient', code, retryAfterMs: res.retryAfterMs, accountProblem: false };
    }
    if (metaCode === MARKETING_HELD_CODE) {
      return { outcome: 'transient', code, retryAfterMs: MARKETING_RETRY_MS, accountProblem: false };
    }
    if (metaCode === 1 || metaCode === 2 || metaCode === 131000) {
      return { outcome: 'ambiguous', code, retryAfterMs: null, accountProblem: false };
    }
    return {
      outcome: 'rejected',
      code,
      retryAfterMs: null,
      accountProblem: ACCOUNT_CODES.has(metaCode),
      templateProblem: TEMPLATE_CODES.has(metaCode),
    };
  }
  return { outcome: res.outcome, code: res.code, retryAfterMs: res.retryAfterMs, accountProblem: false };
}

/**
 * Builds the Graph API body for a rendered payload.
 *
 * @param {string} to - E.164 number, or a BSUID for users known only by it
 *   (sent as `recipient`; Meta: "to" takes precedence when both are sent).
 * @param {object} payload - `{ kind: 'template', name, language, components }` or `{ kind: 'text', text }`.
 * @returns {object}
 */
function buildBody(to, payload) {
  const body = buildMessage(to, payload);
  if (BSUID_RE.test(String(to))) {
    delete body.to;
    body.recipient = to;
  }
  return body;
}

/**
 * Action of an interactive message (24-hour window only, read 2026-12-29):
 * - reply buttons: at most 3, title ≤ 20, id ≤ 256
 *   https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-reply-buttons-messages
 * - list: at most 10 rows, row title ≤ 24, description ≤ 72, button ≤ 20
 *   https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-list-messages
 * - one link button: display_text ≤ 20
 *   https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-cta-url-messages
 *
 * @param {object} payload
 * @returns {object}
 */
function interactiveAction(payload) {
  if (payload.kind === 'list')
    return {
      button: payload.label,
      sections: [
        {
          title: payload.label,
          rows: payload.buttons.map((b) => ({
            id: b.id,
            title: b.title,
            ...(b.description ? { description: b.description } : {}),
          })),
        },
      ],
    };
  if (payload.kind === 'cta')
    return { name: 'cta_url', parameters: { display_text: payload.link.title, url: payload.link.url } };
  return { buttons: payload.buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })) };
}

/**
 * @param {{text?: string, mediaType?: string, link?: string, filename?: string}} header
 * @returns {object}
 */
const interactiveHeader = (header) =>
  header.text
    ? { type: 'text', text: header.text }
    : {
        type: header.mediaType,
        [header.mediaType]: {
          link: header.link,
          ...(header.mediaType === 'document' && header.filename ? { filename: header.filename } : {}),
        },
      };

/**
 * @param {string} to
 * @param {object} payload
 * @returns {object}
 */
function buildMessage(to, payload) {
  if (payload.kind === 'media') {
    const media = { link: payload.link };
    if (payload.caption) media.caption = payload.caption;
    if (payload.mediaType === 'document' && payload.filename) media.filename = payload.filename;
    return {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: payload.mediaType,
      [payload.mediaType]: media,
    };
  }
  if (['buttons', 'list', 'cta'].includes(payload.kind)) {
    return {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive: {
        type: { buttons: 'button', list: 'list', cta: 'cta_url' }[payload.kind],
        ...(payload.header ? { header: interactiveHeader(payload.header) } : {}),
        body: { text: payload.text },
        ...(payload.footer ? { footer: { text: payload.footer } } : {}),
        action: interactiveAction(payload),
      },
    };
  }
  if (payload.kind === 'text') {
    return {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { preview_url: false, body: payload.text },
    };
  }
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    // `policy` is required by the official OpenAPI (LanguageObject); "deterministic" is its only value.
    template: {
      name: payload.name,
      language: { policy: 'deterministic', code: payload.language },
      components: payload.components || [],
    },
  };
}

module.exports = {
  channel: 'whatsapp',
  provider: 'meta',
  DEFAULT_VERSION,
  TEMPLATE_STATUSES,
  SENDABLE_TEMPLATE_STATUSES,
  TEMPLATE_REFRESH_EVENTS,
  HELD_STATUS,
  BSUID_RE,
  buildBody,
  classify,

  /**
   * Why this account cannot send a WhatsApp payload, or null when it can.
   *
   * @param {object} _config
   * @param {{kind: string, meta?: boolean}} payload - `meta: false`: only another provider approved the template
   * @returns {string|null} Reason code.
   */
  refuses: (_config, payload) =>
    payload.kind === 'template' && payload.meta === false ? 'TEMPLATE_NOT_APPROVED' : null,

  /**
   * Sends one message.
   *
   * @param {{config: object, to: string, payload: object, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{outcome: string, providerMessageId: string|null, code: string|null, retryAfterMs: number|null, accountProblem: boolean, held?: boolean}>}
   *   `held: true` (with `code` META_HELD_FOR_QUALITY_ASSESSMENT or META_PAUSED)
   *   when Meta accepted the request but holds the message (template pacing).
   */
  async send({ config, to, payload, settings, fetchImpl }) {
    const { base, version, headers } = endpoint(config, settings);
    const res = await request({
      url: `${base}/${version}/${encodeURIComponent(config.phoneNumberId)}/messages`,
      headers,
      body: JSON.stringify(buildBody(to, payload)),
      timeoutMs: settings?.timeoutMs || 15_000,
      fetchImpl,
    });
    const mapped = classify(res);
    const first = res.json?.messages?.[0];
    const providerMessageId = typeof first?.id === 'string' ? first.id : null;
    const heldCode = mapped.outcome === 'accepted' ? HELD_STATUS[first?.message_status] : undefined;
    if (heldCode) return { ...mapped, code: heldCode, held: true, providerMessageId };
    return { ...mapped, providerMessageId };
  },

  /**
   * Checks the token and phone number id.
   *
   * @param {{config: object, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, code: string|null, info: object}>}
   */
  async testConnection({ config, settings, fetchImpl }) {
    const { base, version, headers } = endpoint(config, settings);
    const res = await request({
      url: `${base}/${version}/${encodeURIComponent(config.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`,
      method: 'GET',
      headers,
      timeoutMs: 10_000,
      fetchImpl,
    });
    if (res.outcome !== 'accepted') return { ok: false, code: classify(res).code, info: {} };
    return {
      ok: true,
      code: null,
      info: {
        displayPhoneNumber: res.json?.display_phone_number || null,
        verifiedName: res.json?.verified_name || null,
        qualityRating: res.json?.quality_rating || null,
      },
    };
  },

  /**
   * Lists the templates of the WhatsApp Business Account.
   *
   * @param {{config: object, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<Array<{id: string, name: string, language: string, status: string, category: string, components: any[]}>>}
   */
  async listTemplates({ config, settings, fetchImpl }) {
    const { base, version, headers } = endpoint(config, settings);
    const items = [];
    let url = `${base}/${version}/${encodeURIComponent(config.wabaId)}/message_templates?fields=id,name,language,status,category,components&limit=100`;
    for (let page = 0; page < 20 && url; page += 1) {
      const res = await request({ url, method: 'GET', headers, timeoutMs: 15_000, fetchImpl });
      if (res.outcome !== 'accepted')
        throw Object.assign(new Error('Template list failed'), { code: classify(res).code });
      for (const t of res.json?.data || []) {
        items.push({
          id: String(t.id),
          name: String(t.name),
          language: String(t.language),
          // An unknown status stays unknown (null): mapping it to PENDING
          // hid states such as a new one Meta adds later.
          status: TEMPLATE_STATUSES.includes(t.status) ? t.status : null,
          category: String(t.category || 'UTILITY'),
          components: Array.isArray(t.components) ? t.components : [],
        });
      }
      const next = res.json?.paging?.next;
      // Only follow pagination links that stay on the configured Graph host.
      url = typeof next === 'string' && next.startsWith(`${base}/`) ? next : null;
    }
    return items;
  },

  /**
   * Reads one template by its id (after REINSTATED, UNARCHIVED or LOCKED).
   * GET /{version}/{template-id}?fields=… (Graph API node
   * WhatsAppBusinessAccountMessageTemplate; not in Meta's v23 OpenAPI).
   *
   * @param {{config: object, id: string, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, template: {id: string, name: string, language: string, status: string|null, category: string}|null, code: string|null}>}
   */
  async getTemplate({ config, id, settings, fetchImpl }) {
    if (!/^\d{1,40}$/.test(String(id || ''))) return { ok: false, template: null, code: 'TEMPLATE_ID_INVALID' };
    const { base, version, headers } = endpoint(config, settings);
    const res = await request({
      url: `${base}/${version}/${id}?fields=id,name,language,status,category`,
      method: 'GET',
      headers,
      timeoutMs: 15_000,
      fetchImpl,
    });
    if (res.outcome !== 'accepted' || !res.json?.id) {
      return { ok: false, template: null, code: res.outcome === 'accepted' ? 'NO_TEMPLATE' : classify(res).code };
    }
    const t = res.json;
    return {
      ok: true,
      code: null,
      template: {
        id: String(t.id),
        name: String(t.name || ''),
        language: String(t.language || ''),
        status: TEMPLATE_STATUSES.includes(t.status) ? t.status : null,
        category: String(t.category || 'UTILITY'),
      },
    };
  },

  /**
   * Submits a template for review.
   *
   * @param {{config: object, template: {name: string, language: string, category: string, parameterFormat: string, components: any[]}, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, id: string|null, status: string|null, code: string|null}>}
   */
  async submitTemplate({ config, template, settings, fetchImpl }) {
    const { base, version, headers } = endpoint(config, settings);
    const res = await request({
      url: `${base}/${version}/${encodeURIComponent(config.wabaId)}/message_templates`,
      headers,
      body: JSON.stringify({
        name: template.name,
        language: template.language,
        category: template.category,
        parameter_format: template.parameterFormat === 'positional' ? 'positional' : 'named',
        components: template.components,
      }),
      timeoutMs: 15_000,
      fetchImpl,
    });
    if (res.outcome !== 'accepted') return { ok: false, id: null, status: null, code: classify(res).code };
    return { ok: true, id: String(res.json?.id || ''), status: res.json?.status || 'PENDING', code: null };
  },

  /**
   * Uploads a template sample with the Resumable Upload API and returns the
   * file handle for `example.header_handle`.
   *
   * @param {{appId: string, accessToken: string, bytes: Buffer, fileName: string, mimeType: string, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, handle: string|null, code: string|null}>}
   */
  async uploadSample({ appId, accessToken, bytes, fileName, mimeType, settings = {}, fetchImpl }) {
    const base = settings.baseUrl || DEFAULT_BASE;
    const version = settings.graphVersion || DEFAULT_VERSION;
    const query = new URLSearchParams({
      file_name: fileName,
      file_length: String(bytes.length),
      file_type: mimeType,
    });
    const session = await request({
      url: `${base}/${version}/${encodeURIComponent(appId)}/uploads?${query}`,
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
      timeoutMs: 15_000,
      fetchImpl,
    });
    const id = session.json?.id;
    if (session.outcome !== 'accepted' || typeof id !== 'string' || !/^upload:[A-Za-z0-9_=:.-]{1,400}$/.test(id)) {
      return {
        ok: false,
        handle: null,
        code: session.outcome === 'accepted' ? 'NO_UPLOAD_ID' : classify(session).code,
      };
    }
    const upload = await request({
      url: `${base}/${version}/${id}`,
      headers: { authorization: `OAuth ${accessToken}`, file_offset: '0', accept: 'application/json' },
      body: bytes,
      timeoutMs: 60_000,
      fetchImpl,
    });
    const handle = upload.json?.h;
    if (upload.outcome !== 'accepted' || typeof handle !== 'string' || !handle) {
      return { ok: false, handle: null, code: upload.outcome === 'accepted' ? 'NO_HANDLE' : classify(upload).code };
    }
    return { ok: true, handle, code: null };
  },

  /**
   * Downloads inbound media: GET /{media-id} for a fresh URL (valid 5
   * minutes), then the file with the access token. Media ids from webhooks
   * expire after 7 days.
   * https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media
   *
   * @param {{config: object, ref: {id: string}, maxBytes: number, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, bytes?: Buffer, mime?: string|null, code: string|null}>}
   */
  async downloadMedia({ config, ref, maxBytes, settings, fetchImpl }) {
    if (!/^\d{1,40}$/.test(String(ref?.id || ''))) return { ok: false, code: 'MEDIA_REF_INVALID' };
    const { base, version, headers } = endpoint(config, settings);
    const info = await request({
      url: `${base}/${version}/${ref.id}`,
      method: 'GET',
      headers,
      timeoutMs: 15_000,
      fetchImpl,
    });
    if (info.outcome !== 'accepted') {
      return { ok: false, code: info.status === 404 || info.status === 400 ? 'MEDIA_EXPIRED' : 'MEDIA_FETCH_FAILED' };
    }
    const size = Number(info.json?.file_size);
    if (Number.isFinite(size) && size > maxBytes) return { ok: false, code: 'MEDIA_TOO_LARGE' };
    const url = info.json?.url;
    if (!onHost(url, MEDIA_HOSTS, settings?.baseUrl)) return { ok: false, code: 'MEDIA_HOST_REFUSED' };
    const file = await fetchLimited({
      url,
      headers: { authorization: `Bearer ${config.accessToken}` },
      maxBytes,
      fetchImpl,
    });
    if (!file.ok) {
      const code = { TOO_LARGE: 'MEDIA_TOO_LARGE', EXPIRED: 'MEDIA_EXPIRED' }[file.code] || 'MEDIA_FETCH_FAILED';
      return { ok: false, code };
    }
    return { ok: true, bytes: file.bytes, mime: info.json?.mime_type || null, code: null };
  },

  /*
   * Embedded Signup (read 2026-11-11, re-read 2026-12-01):
   * - https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation
   * - https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider
   *   1. GET /oauth/access_token?client_id&client_secret&code -> business token
   *   2. POST /<WABA_ID>/subscribed_apps (Bearer business token)
   *   3. POST /<PHONE_NUMBER_ID>/register {messaging_product, pin} (new numbers only)
   * - https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users.md
   *   Business App numbers (Coexistence) skip register and start the one-time
   *   contacts and history syncs: POST /<PHONE_NUMBER_ID>/smb_app_data
   *   {messaging_product, sync_type: smb_app_state_sync | history}, within 24 hours.
   *   Webhook fields for them: account_update, history, smb_app_state_sync,
   *   smb_message_echoes; throughput is fixed at 20 messages per second.
   */

  /**
   * Exchanges the Embedded Signup code (valid for 5 minutes) for a business token.
   *
   * @param {{appId: string, appSecret: string, code: string, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, accessToken: string|null, code: string|null}>}
   */
  async exchangeCode({ appId, appSecret, code, settings = {}, fetchImpl }) {
    const base = settings.baseUrl || DEFAULT_BASE;
    const version = settings.graphVersion || DEFAULT_VERSION;
    const query = new URLSearchParams({ client_id: appId, client_secret: appSecret, code });
    const res = await request({
      url: `${base}/${version}/oauth/access_token?${query}`,
      method: 'GET',
      headers: { accept: 'application/json' },
      timeoutMs: 15_000,
      fetchImpl,
    });
    const token = res.outcome === 'accepted' ? res.json?.access_token : null;
    if (typeof token !== 'string' || !token) {
      return { ok: false, accessToken: null, code: res.outcome === 'accepted' ? 'NO_TOKEN' : classify(res).code };
    }
    return { ok: true, accessToken: token, code: null };
  },

  /**
   * Subscribes this app to the webhooks of the customer's WABA.
   *
   * @param {{config: object, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, code: string|null}>}
   */
  async subscribeApp({ config, settings, fetchImpl }) {
    const { base, version, headers } = endpoint(config, settings);
    const res = await request({
      url: `${base}/${version}/${encodeURIComponent(config.wabaId)}/subscribed_apps`,
      headers,
      timeoutMs: 15_000,
      fetchImpl,
    });
    return res.outcome === 'accepted' ? { ok: true, code: null } : { ok: false, code: classify(res).code };
  },

  /**
   * Registers a new Cloud API number with its two-step verification PIN.
   *
   * @param {{config: object, pin: string, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, code: string|null}>}
   */
  async registerNumber({ config, pin, settings, fetchImpl }) {
    const { base, version, headers } = endpoint(config, settings);
    const res = await request({
      url: `${base}/${version}/${encodeURIComponent(config.phoneNumberId)}/register`,
      headers,
      body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
      timeoutMs: 15_000,
      fetchImpl,
    });
    return res.outcome === 'accepted' ? { ok: true, code: null } : { ok: false, code: classify(res).code };
  },

  /**
   * Starts a one-time Business App sync (contacts or message history).
   *
   * @param {{config: object, syncType: 'smb_app_state_sync'|'history', settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, code: string|null}>}
   */
  async startBusinessAppSync({ config, syncType, settings, fetchImpl }) {
    const { base, version, headers } = endpoint(config, settings);
    const res = await request({
      url: `${base}/${version}/${encodeURIComponent(config.phoneNumberId)}/smb_app_data`,
      headers,
      body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: syncType }),
      timeoutMs: 15_000,
      fetchImpl,
    });
    return res.outcome === 'accepted' ? { ok: true, code: null } : { ok: false, code: classify(res).code };
  },
};
