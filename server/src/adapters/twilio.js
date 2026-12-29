'use strict';

/**
 * Twilio adapter: SMS, RCS, WhatsApp and number lookup.
 *
 * Sources (read 2026-11-10):
 * - Messages: https://www.twilio.com/docs/messaging/api/message-resource
 *   POST https://api.twilio.com/2010-04-01/Accounts/{AccountSid}/Messages.json,
 *   basic auth (Account SID or API key SID : auth token / secret), form fields
 *   To, From | MessagingServiceSid, Body, StatusCallback. Status values
 *   queued, sending, sent, failed, delivered, undelivered, accepted, ...
 * - Lookup v2: https://www.twilio.com/docs/lookup/v2-api/line-type-intelligence
 *   GET https://lookups.twilio.com/v2/PhoneNumbers/{n}?Fields=line_type_intelligence
 * - Webhook signature: utils/signatures.js
 *
 * RCS (read 2026-11-11):
 * - https://www.twilio.com/docs/rcs/send-an-rcs-message : RCS goes through the
 *   same Messages API with the Messaging Service that holds the RCS sender.
 *   With `To=rcs:+…` Twilio does not fall back to SMS by itself, so
 *   MessageGate's own chain decides (rcs → whatsapp → telegram → sms). `Body` plus
 *   `MediaUrl` becomes a rich card; `ContentSid` + `ContentVariables` sends a
 *   Content template (twilio/card with title, media and buttons).
 * - https://www.twilio.com/docs/api/errors/63036 : the number cannot be
 *   reached over RCS (device not RCS capable, offline).
 * - https://www.twilio.com/docs/content/twiliocard : POST
 *   https://content.twilio.com/v1/Content with `types['twilio/card']`.
 * - Status `read` is reported for RCS (message-resource, MessageStatus).
 * - Twilio has no RCS capability lookup (Lookup v2 data packages:
 *   https://www.twilio.com/docs/lookup/v2-api); capability is learned from sends.
 *
 * WhatsApp (read 2026-12-29):
 * - https://www.twilio.com/docs/whatsapp/api : the same Messages API with
 *   `whatsapp:+…` addresses. Text and media are free inside the 24-hour
 *   window; everything else is a Content resource (twilio-content.js).
 * - https://www.twilio.com/docs/content/content-api-resources : create a
 *   Content resource and hand it in for Meta's review. Twilio has no webhook
 *   for the decision, so MessageGate asks for it (core/twilio-templates.js).
 * - https://www.twilio.com/docs/whatsapp/api/senders : state and webhook
 *   address of a WhatsApp number.
 */
const { request } = require('./http');
const { fetchLimited, onHost } = require('../utils/download');
const { REVIEW_STATUS, TWILIO_BODY_MAX, NEEDS_CONTENT } = require('./twilio-content');

/**
 * Twilio media: "Twilio enforces HTTP Basic Authentication for all media
 * URLs" (https://www.twilio.com/docs/messaging/api/media-resource). A media
 * URL may answer with a redirect to a short-lived storage URL; only Twilio's
 * media hosts are followed (not documented on docs pages, see AGENTS.md).
 */
const MEDIA_REDIRECT_HOSTS = [/(^|\.)twiliocdn\.com$/, /(^|\.)twilio\.com$/, /^s3-external-1\.amazonaws\.com$/];

const API_BASE = 'https://api.twilio.com';
const LOOKUP_BASE = 'https://lookups.twilio.com';
const CONTENT_BASE = 'https://content.twilio.com';
const MESSAGING_BASE = 'https://messaging.twilio.com';
const CONTENT_SID = /^HX[0-9a-f]{32}$/;
/** Shared test number of the Twilio Sandbox for WhatsApp; it is not in the list of senders. */
const WHATSAPP_SANDBOX = '+14155238886';
/** Twilio returns at most this many Content resources and senders in one page. */
const PAGE_SIZE = 500;
const MAX_PAGES = 20;

/** Twilio error codes that are about the recipient (permanent). */
const RECIPIENT_CODES = new Set([
  21211, 21214, 21408, 21610, 21612, 21614, 63003, 63015, 63016, 63021, 63024, 63032, 63033, 63035, 63036, 63049, 63050,
]);
/**
 * 21610 "Attempt to send to unsubscribed recipient": the recipient replied
 * STOP and Twilio blocks every further message from this sender until they
 * reply START (https://www.twilio.com/docs/api/errors/21610).
 */
const OPTED_OUT_CODES = new Set([21610]);
/**
 * Twilio error codes about the account or sender configuration. The WhatsApp
 * ones mean that this number cannot send at all: sender unknown or not
 * connected (63001, 63002, 63007, 63008), Meta business account not linked,
 * locked or disabled (63020, 63051, 63112), number moved (63059), daily limit
 * of the account used up (63038).
 */
const ACCOUNT_CODES = new Set([
  20003, 20404, 21212, 21606, 21659, 30007, 63001, 63002, 63007, 63008, 63020, 63038, 63051, 63059, 63112,
]);
/**
 * Nothing was sent and it may work in a moment: too many requests (20429,
 * 63017, 63018), full queue of the sender (21611,
 * https://www.twilio.com/docs/api/errors/21611), a new template that is not
 * known everywhere at Twilio for up to ten minutes (63053).
 */
const LATER_CODES = new Set([20429, 21611, 63017, 63018, 63053]);
/** This account's copy of the template is rejected, paused, disabled or gone. */
const TEMPLATE_CODES = new Set([21655, 63040, 63041, 63042]);

/** Maps Twilio MessageStatus to MessageGate updates. */
const STATUS = Object.freeze({
  queued: null,
  accepted: null,
  sending: null,
  sent: 'sent',
  delivered: 'delivered',
  read: 'read',
  undelivered: 'failed',
  failed: 'failed',
  canceled: 'failed',
});

/**
 * @param {object} config
 * @returns {string}
 */
function basicAuth(config) {
  const user = config.apiKeySid || config.accountSid;
  const secret = config.apiKeySid ? config.apiKeySecret : config.authToken;
  return `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}`;
}

/** @param {object} res - Failed answer. @returns {string} Twilio's own code when it names one. */
function errorCode(res) {
  const code = Number(res.json?.code);
  return code > 0 ? `TWILIO_${code}` : res.code;
}

/** @param {object} config @returns {Record<string, string>} */
const jsonHeaders = (config) => ({
  authorization: basicAuth(config),
  accept: 'application/json',
  'content-type': 'application/json',
});

/**
 * Status and reason of a review as MessageGate stores them.
 *
 * @param {{status?: string, rejection_reason?: string}|null|undefined} review
 * @returns {{status: string|null, reason: string|null}} `status` is null for a value this version does not know.
 */
const reviewOf = (review) => ({
  status: REVIEW_STATUS[String(review?.status || '').toLowerCase()] || null,
  reason: review?.rejection_reason ? String(review.rejection_reason).slice(0, 300) : null,
});

/**
 * Reads every page of a list. Only the page token is taken from the answer,
 * never the address, so the credentials go to Twilio and nowhere else.
 *
 * @param {{config: object, url: string, key: string, fetchImpl?: Function}} input
 * @returns {Promise<{ok: boolean, items: object[], code: string|null, complete: boolean}>} `complete`: nothing was left out
 */
async function listAll({ config, url, key, fetchImpl }) {
  const items = [];
  let page = '';
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const res = await request({
      url: `${url}${page}`,
      method: 'GET',
      headers: { authorization: basicAuth(config), accept: 'application/json' },
      timeoutMs: 15_000,
      fetchImpl,
    });
    if (res.outcome !== 'accepted') return { ok: false, items, code: errorCode(res), complete: false };
    items.push(...(Array.isArray(res.json?.[key]) ? res.json[key] : []));
    const next = res.json?.meta?.next_page_url;
    if (!next) return { ok: true, items, code: null, complete: true };
    const query = new URL(next, url).searchParams;
    page = `&Page=${encodeURIComponent(query.get('Page') || String(i + 1))}&PageToken=${encodeURIComponent(query.get('PageToken') || '')}`;
  }
  return { ok: true, items, code: null, complete: false };
}

/**
 * Form fields of a WhatsApp message.
 *
 * @param {URLSearchParams} form
 * @param {object} config
 * @param {string} to - E.164 number or business-scoped user ID.
 * @param {object} payload - As built by the sender.
 * @returns {void}
 */
function whatsappForm(form, config, to, payload) {
  form.set('To', `whatsapp:${to}`);
  // The 24-hour window belongs to a number, so a named number wins over the
  // Messaging Service, which chooses one itself.
  if (config.from) form.set('From', `whatsapp:${config.from}`);
  else form.set('MessagingServiceSid', config.messagingServiceSid);
  if (payload.contentSid) {
    form.set('ContentSid', payload.contentSid);
    if (Object.keys(payload.contentVariables || {}).length)
      form.set('ContentVariables', JSON.stringify(payload.contentVariables));
    return;
  }
  const text = payload.kind === 'media' ? payload.caption : payload.text;
  if (text) form.set('Body', text);
  if (payload.kind === 'media') form.set('MediaUrl', payload.link);
}

module.exports = {
  channel: 'sms',
  provider: 'twilio',
  STATUS,
  WHATSAPP_SANDBOX,

  /**
   * Why this account cannot send a WhatsApp payload, or null when it can.
   *
   * @param {object} config
   * @param {object} payload
   * @returns {string|null} Reason code.
   */
  refuses(config, payload) {
    if (payload.kind === 'template') return payload.twilio?.[config.accountSid] ? null : 'TEMPLATE_NOT_APPROVED';
    // "If you pass the Body parameter on a message with one of these media
    // types, the body is ignored and not delivered" (video, audio, document):
    // https://www.twilio.com/docs/messaging/api/message-resource
    if (payload.kind === 'media' && payload.mediaType !== 'image' && payload.caption) return 'ATTACHMENT_UNSUPPORTED';
    const text = payload.kind === 'media' ? payload.caption : payload.text;
    return ['text', 'media'].includes(payload.kind) && String(text || '').length > TWILIO_BODY_MAX
      ? 'TEXT_TOO_LONG'
      : null;
  },

  /** @param {object} payload @returns {boolean} The payload is sent as a Content resource made for its form. */
  needsContent: (payload) => NEEDS_CONTENT.has(payload.kind),

  /**
   * @param {{config: object, to: string, payload: {text: string}, statusCallbackUrl?: string, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{outcome: string, providerMessageId: string|null, code: string|null, retryAfterMs: number|null, accountProblem: boolean}>}
   */
  async send({ config, to, payload, channel, statusCallbackUrl, settings, fetchImpl }) {
    const form = new URLSearchParams();
    if (channel === 'whatsapp')
      whatsappForm(form, config, to, payload.kind === 'template' ? payload.twilio[config.accountSid] : payload);
    else if (channel === 'rcs') {
      // Without the rcs: prefix Twilio would fall back to SMS on its own and
      // MessageGate could not tell which channel was used.
      form.set('To', config.twilioFallback ? to : `rcs:${to}`);
      form.set('MessagingServiceSid', config.messagingServiceSid);
      if (payload.contentSid) {
        form.set('ContentSid', payload.contentSid);
        if (payload.contentVariables) form.set('ContentVariables', JSON.stringify(payload.contentVariables));
      } else {
        if (payload.text) form.set('Body', payload.text);
        if (payload.mediaUrl) form.set('MediaUrl', payload.mediaUrl);
      }
    } else {
      form.set('To', to);
      form.set('Body', payload.text);
      if (config.messagingServiceSid) form.set('MessagingServiceSid', config.messagingServiceSid);
      else form.set('From', config.from);
    }
    if (statusCallbackUrl) form.set('StatusCallback', statusCallbackUrl);
    const res = await request({
      url: `${settings?.baseUrl || API_BASE}/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`,
      headers: {
        authorization: basicAuth(config),
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      timeoutMs: settings?.timeoutMs || 15_000,
      fetchImpl,
    });
    if (res.outcome === 'accepted') {
      return {
        outcome: 'accepted',
        providerMessageId: res.json?.sid || null,
        code: null,
        retryAfterMs: null,
        accountProblem: false,
      };
    }
    const twilioCode = Number(res.json?.code);
    if (Number.isFinite(twilioCode)) {
      const code = `TWILIO_${twilioCode}`;
      if (LATER_CODES.has(twilioCode))
        return {
          outcome: 'transient',
          providerMessageId: null,
          code,
          retryAfterMs: res.retryAfterMs,
          accountProblem: false,
        };
      if (res.outcome === 'rejected' || RECIPIENT_CODES.has(twilioCode) || ACCOUNT_CODES.has(twilioCode)) {
        return {
          outcome: 'rejected',
          providerMessageId: null,
          code,
          retryAfterMs: null,
          accountProblem: ACCOUNT_CODES.has(twilioCode),
          templateProblem: TEMPLATE_CODES.has(twilioCode),
          optedOut: OPTED_OUT_CODES.has(twilioCode),
        };
      }
    }
    return {
      outcome: res.outcome,
      providerMessageId: null,
      code: res.code,
      retryAfterMs: res.retryAfterMs,
      accountProblem: false,
    };
  },

  /**
   * @param {{config: object, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, code: string|null, info: object}>}
   */
  async testConnection({ config, settings, fetchImpl }) {
    const res = await request({
      url: `${settings?.baseUrl || API_BASE}/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}.json`,
      method: 'GET',
      headers: { authorization: basicAuth(config), accept: 'application/json' },
      timeoutMs: 10_000,
      fetchImpl,
    });
    if (res.outcome !== 'accepted') return { ok: false, code: res.code, info: {} };
    return { ok: true, code: null, info: { status: res.json?.status || null } };
  },

  /**
   * Downloads inbound media from the MediaUrl of a webhook. The URL must be
   * this account's media resource on api.twilio.com.
   *
   * @param {{config: object, ref: {url: string}, maxBytes: number, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, bytes?: Buffer, mime?: string|null, code: string|null}>}
   */
  async downloadMedia({ config, ref, maxBytes, settings, fetchImpl }) {
    const base = settings?.baseUrl || API_BASE;
    const prefix = `${base}/2010-04-01/Accounts/${config.accountSid}/Messages/`;
    const value = String(ref?.url || '');
    if (!value.startsWith(prefix) || !/\/Media\/ME[0-9a-f]{32}$/.test(value) || value.includes('..')) {
      return { ok: false, code: 'MEDIA_HOST_REFUSED' };
    }
    let file = await fetchLimited({
      url: value,
      headers: { authorization: basicAuth(config) },
      maxBytes,
      fetchImpl,
      redirect: 'manual',
    });
    if (!file.ok && file.code === 'REDIRECT') {
      if (!onHost(file.location, MEDIA_REDIRECT_HOSTS, settings?.baseUrl))
        return { ok: false, code: 'MEDIA_HOST_REFUSED' };
      file = await fetchLimited({ url: file.location, maxBytes, fetchImpl });
    }
    if (!file.ok) {
      const code = { TOO_LARGE: 'MEDIA_TOO_LARGE', EXPIRED: 'MEDIA_EXPIRED' }[file.code] || 'MEDIA_FETCH_FAILED';
      return { ok: false, code };
    }
    return { ok: true, bytes: file.bytes, mime: file.contentType, code: null };
  },

  /**
   * Creates a Content resource: an RCS card with its text version, a
   * WhatsApp template for review or the form of a window message.
   *
   * @param {{config: object, content: {friendlyName: string, language: string, variables: Record<string,string>, types: object}, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, sid: string|null, code: string|null, outcome: string}>}
   */
  async createContent({ config, content, settings, fetchImpl }) {
    const res = await request({
      url: `${settings?.contentBaseUrl || CONTENT_BASE}/v1/Content`,
      headers: jsonHeaders(config),
      body: JSON.stringify({
        friendly_name: content.friendlyName,
        language: content.language,
        variables: content.variables,
        types: content.types,
      }),
      timeoutMs: 15_000,
      fetchImpl,
    });
    const sid = res.json?.sid;
    if (res.outcome !== 'accepted' || typeof sid !== 'string' || !CONTENT_SID.test(sid))
      return { ok: false, sid: null, code: errorCode(res) || 'INVALID_RESPONSE', outcome: res.outcome };
    return { ok: true, sid, code: null, outcome: res.outcome };
  },

  /**
   * Hands a Content resource in for Meta's review.
   *
   * @param {{config: object, sid: string, name: string, category: string, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, status: string|null, reason: string|null, code: string|null}>}
   */
  async submitForReview({ config, sid, name, category, settings, fetchImpl }) {
    const res = await request({
      url: `${settings?.contentBaseUrl || CONTENT_BASE}/v1/Content/${encodeURIComponent(sid)}/ApprovalRequests/whatsapp`,
      headers: jsonHeaders(config),
      body: JSON.stringify({ name, category }),
      timeoutMs: 15_000,
      fetchImpl,
    });
    if (res.outcome !== 'accepted') return { ok: false, status: null, reason: null, code: errorCode(res) };
    return { ok: true, code: null, ...reviewOf(res.json) };
  },

  /**
   * Reads the decision on a Content resource.
   *
   * @param {{config: object, sid: string, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, status: string|null, reason: string|null, code: string|null, gone: boolean}>}
   *   `gone`: the resource was deleted at Twilio
   */
  async reviewStatus({ config, sid, settings, fetchImpl }) {
    const res = await request({
      url: `${settings?.contentBaseUrl || CONTENT_BASE}/v1/Content/${encodeURIComponent(sid)}/ApprovalRequests`,
      method: 'GET',
      headers: { authorization: basicAuth(config), accept: 'application/json' },
      timeoutMs: 15_000,
      fetchImpl,
    });
    if (res.outcome !== 'accepted')
      return { ok: false, status: null, reason: null, code: errorCode(res), gone: res.status === 404 };
    return { ok: true, code: null, gone: false, ...reviewOf(res.json?.whatsapp) };
  },

  /**
   * Every Content resource of the account with its review.
   *
   * @param {{config: object, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, code: string|null, complete: boolean, items: Array<{sid: string, name: string, language: string, types: object, status: string|null, reason: string|null}>}>}
   */
  async listContents({ config, settings, fetchImpl }) {
    const url = `${settings?.contentBaseUrl || CONTENT_BASE}/v1/ContentAndApprovals?PageSize=${PAGE_SIZE}`;
    const { ok, items, code, complete } = await listAll({ config, url, key: 'contents', fetchImpl });
    return {
      ok,
      code,
      complete,
      items: items
        .filter((item) => CONTENT_SID.test(String(item?.sid)))
        .map((item) => ({
          sid: item.sid,
          name: String(item.approval_requests?.name || ''),
          language: String(item.language || ''),
          types: item.types || {},
          ...reviewOf(item.approval_requests),
        })),
    };
  },

  /**
   * @param {{config: object, sid: string, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, code: string|null}>}
   */
  async deleteContent({ config, sid, settings, fetchImpl }) {
    const res = await request({
      url: `${settings?.contentBaseUrl || CONTENT_BASE}/v1/Content/${encodeURIComponent(sid)}`,
      method: 'DELETE',
      headers: { authorization: basicAuth(config), accept: 'application/json' },
      timeoutMs: 15_000,
      fetchImpl,
    });
    return { ok: res.outcome === 'accepted', code: res.outcome === 'accepted' ? null : errorCode(res) };
  },

  /**
   * State and webhook addresses of a WhatsApp number.
   *
   * @param {{config: object, number: string, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, code: string|null, sender: {sid: string, status: string, callbackUrl: string|null, statusCallbackUrl: string|null}|null}>}
   */
  async whatsappSender({ config, number, settings, fetchImpl }) {
    const url = `${settings?.messagingBaseUrl || MESSAGING_BASE}/v2/Channels/Senders?Channel=whatsapp&PageSize=${PAGE_SIZE}`;
    const { ok, items, code } = await listAll({ config, url, key: 'senders', fetchImpl });
    const found = items.find((item) => item?.sender_id === `whatsapp:${number}`);
    return {
      ok: ok || Boolean(found),
      code: found ? null : code,
      sender: found
        ? {
            sid: String(found.sid),
            status: String(found.status || ''),
            callbackUrl: found.webhook?.callback_url || null,
            statusCallbackUrl: found.webhook?.status_callback_url || null,
          }
        : null,
    };
  },

  /**
   * Sets where Twilio delivers the messages of a WhatsApp number.
   *
   * @param {{config: object, sid: string, callbackUrl: string, statusCallbackUrl?: string|null, settings?: object, fetchImpl?: Function}} input -
   *   `statusCallbackUrl`: the address that is set already, sent along so that it stays
   * @returns {Promise<{ok: boolean, code: string|null}>}
   */
  async setSenderWebhook({ config, sid, callbackUrl, statusCallbackUrl, settings, fetchImpl }) {
    const res = await request({
      url: `${settings?.messagingBaseUrl || MESSAGING_BASE}/v2/Channels/Senders/${encodeURIComponent(sid)}`,
      headers: jsonHeaders(config),
      body: JSON.stringify({
        webhook: {
          callback_url: callbackUrl,
          callback_method: 'POST',
          ...(statusCallbackUrl ? { status_callback_url: statusCallbackUrl } : {}),
        },
      }),
      timeoutMs: 15_000,
      fetchImpl,
    });
    return { ok: res.outcome === 'accepted', code: res.outcome === 'accepted' ? null : errorCode(res) };
  },

  /**
   * Line type lookup (paid per request).
   *
   * @param {{config: object, e164: string, settings?: object, fetchImpl?: Function}} input
   * @returns {Promise<{ok: boolean, valid: boolean|null, lineType: string|null, code: string|null}>}
   */
  async lookup({ config, e164, settings, fetchImpl }) {
    const res = await request({
      url: `${settings?.lookupBaseUrl || LOOKUP_BASE}/v2/PhoneNumbers/${encodeURIComponent(e164)}?Fields=line_type_intelligence`,
      method: 'GET',
      headers: { authorization: basicAuth(config), accept: 'application/json' },
      timeoutMs: 10_000,
      fetchImpl,
    });
    if (res.outcome !== 'accepted') return { ok: false, valid: null, lineType: null, code: res.code };
    return {
      ok: true,
      valid: res.json?.valid === true,
      lineType: res.json?.line_type_intelligence?.type || null,
      code: res.json?.line_type_intelligence?.error_code
        ? `TWILIO_${res.json.line_type_intelligence.error_code}`
        : null,
    };
  },
};
