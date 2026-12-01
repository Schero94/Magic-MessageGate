'use strict';

/**
 * Webhook signature checks for every provider. Each `verify*` function takes
 * the raw request body (Buffer, exactly as received) and returns a boolean;
 * comparisons are constant time. The matching `sign*` helpers produce the
 * same values and are used by tests and by the fake provider servers.
 *
 * Sources (read 2026-11-10):
 * - Meta: X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(raw body, app secret)
 *   https://developers.facebook.com/docs/graph-api/webhooks/getting-started
 * - Telegram: header X-Telegram-Bot-Api-Secret-Token equals the secret_token
 *   given to setWebhook (1-256 chars, A-Z a-z 0-9 _ -)
 *   https://core.telegram.org/bots/api#setwebhook
 * - seven.io: X-Signature = HMAC-SHA256(signing key, timestamp \n nonce \n
 *   method \n url \n md5(body) [\n account id]), hex; X-Timestamp not older
 *   than 30 s; nonce unique. https://docs.seven.io/en/rest-api/signing
 * - Twilio: X-Twilio-Signature = base64(HMAC-SHA1(auth token, url +
 *   concatenation of sorted form keys and values)), or HMAC-SHA256 with a
 *   shared webhook key (see the Twilio section below; re-read 2026-12-01).
 *   https://www.twilio.com/docs/usage/webhooks/webhooks-security
 */
const crypto = require('crypto');
const querystring = require('querystring');

/**
 * @param {string|Buffer} a
 * @param {string|Buffer} b
 * @returns {boolean}
 */
function timingSafe(a, b) {
  const left = Buffer.isBuffer(a) ? a : Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.isBuffer(b) ? b : Buffer.from(String(b ?? ''), 'utf8');
  if (left.length !== right.length || left.length === 0) return false;
  return crypto.timingSafeEqual(left, right);
}

/* ---------------------------------------------------------------- Meta */

/**
 * @param {Buffer} rawBody
 * @param {string} appSecret
 * @returns {string} Header value `sha256=<hex>`.
 */
function signMeta(rawBody, appSecret) {
  return `sha256=${crypto.createHmac('sha256', String(appSecret)).update(rawBody).digest('hex')}`;
}

/**
 * @param {Buffer} rawBody
 * @param {string|undefined} header - X-Hub-Signature-256
 * @param {string} appSecret
 * @returns {boolean}
 */
function verifyMeta(rawBody, header, appSecret) {
  if (!appSecret || typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  if (!Buffer.isBuffer(rawBody)) return false;
  return timingSafe(signMeta(rawBody, appSecret), header.trim().toLowerCase());
}

/* ------------------------------------------------------------ Telegram */

/**
 * @param {string|undefined} header - X-Telegram-Bot-Api-Secret-Token
 * @param {string} secret
 * @returns {boolean}
 */
function verifyTelegram(header, secret) {
  if (!secret || typeof header !== 'string') return false;
  return timingSafe(header, secret);
}

/* ------------------------------------------------------------ seven.io */

/**
 * @param {{signingKey: string, timestamp: number|string, nonce: string, method: string, url: string, rawBody: Buffer, accountId?: string}} input
 * @returns {string} Lower-case hex signature.
 */
function signSeven({ signingKey, timestamp, nonce, method, url, rawBody, accountId }) {
  const bodyMd5 = crypto
    .createHash('md5')
    .update(rawBody || Buffer.alloc(0))
    .digest('hex');
  const lines = [String(timestamp), String(nonce), String(method).toUpperCase(), String(url), bodyMd5];
  if (accountId) lines.push(String(accountId));
  return crypto.createHmac('sha256', String(signingKey)).update(lines.join('\n')).digest('hex');
}

/**
 * @param {{signingKey: string, headers: Record<string, string|undefined>, method: string, url: string, rawBody: Buffer, now?: number, toleranceSeconds?: number}} input
 * @returns {{ok: boolean, nonce?: string, reason?: string}}
 */
function verifySeven({ signingKey, headers, method, url, rawBody, now = Date.now(), toleranceSeconds = 30 }) {
  if (!signingKey) return { ok: false, reason: 'no_key' };
  const signature = headers['x-signature'];
  const timestamp = Number(headers['x-timestamp']);
  const nonce = headers['x-nonce'];
  if (!signature || !Number.isFinite(timestamp) || typeof nonce !== 'string' || !/^[A-Za-z0-9]{8,128}$/.test(nonce)) {
    return { ok: false, reason: 'headers' };
  }
  const ageSeconds = now / 1000 - timestamp;
  if (ageSeconds > toleranceSeconds || ageSeconds < -toleranceSeconds) return { ok: false, reason: 'stale' };
  const expected = signSeven({
    signingKey,
    timestamp: headers['x-timestamp'],
    nonce,
    method,
    url,
    rawBody,
    accountId: headers['x-account-id'],
  });
  return timingSafe(expected, String(signature).toLowerCase())
    ? { ok: true, nonce }
    : { ok: false, reason: 'mismatch' };
}

/* -------------------------------------------------------------- Twilio */

/*
 * Port of twilio-node's request validation (src/webhooks/webhooks.ts at
 * 17e899f6, 2026-11-05) instead of the `twilio` package (17 MB, six
 * runtime dependencies). Docs: https://www.twilio.com/docs/usage/webhooks/webhooks-security
 * - Form POST: HMAC over the URL plus every parameter, sorted by name;
 *   repeated fields are de-duplicated and sorted by value.
 * - JSON body: Twilio adds `bodySHA256` (hex SHA-256 of the raw body) to
 *   the URL and signs the URL alone; the body hash is checked as well.
 * - The URL is tried with and without the scheme's default port, and with a
 *   normalised and legacy-encoded query string, as the official validator does.
 * - `X-Twilio-Webhooks-Signature-Settings: key=<id>,algorithm=HMAC_SHA256|HMAC_SHA1`
 *   means a shared webhook key signed the request (HMAC-SHA256 or SHA1 with
 *   that key's secret); without the header the auth token signed it (SHA1).
 */

/**
 * Splits a URL without normalising it (keeps the exact characters Twilio signed).
 *
 * @param {string} url
 * @returns {{scheme: string, userInfo: string, host: string, port: string, rest: string}|null}
 */
function splitUrl(url) {
  const match = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)/i.exec(url);
  if (!match) return null;
  const [prefix, scheme, authority] = match;
  const userInfoEnd = authority.lastIndexOf('@');
  const hostAndPort = authority.slice(userInfoEnd + 1);
  const portStart = hostAndPort.indexOf(':', hostAndPort.lastIndexOf(']') + 1);
  return {
    scheme,
    userInfo: authority.slice(0, userInfoEnd + 1),
    host: portStart === -1 ? hostAndPort : hostAndPort.slice(0, portStart),
    port: portStart === -1 ? '' : hostAndPort.slice(portStart),
    rest: url.slice(prefix.length),
  };
}

/** @param {string} url @returns {string} URL with the scheme's default port. */
function addPort(url) {
  const parts = splitUrl(url);
  if (!parts || parts.port) return url;
  const port = parts.scheme.toLowerCase() === 'https://' ? ':443' : ':80';
  return parts.scheme + parts.userInfo + parts.host + port + parts.rest;
}

/** @param {string} url @returns {string} URL without a port. */
function removePort(url) {
  const parts = splitUrl(url);
  return parts ? parts.scheme + parts.userInfo + parts.host + parts.rest : url;
}

/**
 * Re-encodes the query string like Node's legacy `querystring` module.
 *
 * @param {string} url
 * @returns {string}
 */
function withLegacyQuerystring(url) {
  const queryStart = url.indexOf('?');
  if (queryStart === -1 || queryStart === url.length - 1) return url;
  const qs = querystring.parse(url.slice(queryStart + 1));
  return `${url.slice(0, queryStart)}?${querystring.stringify(qs)}`;
}

/**
 * @param {string|undefined|null} algorithm - HMAC_SHA1 (default) or HMAC_SHA256.
 * @returns {'sha1'|'sha256'|null}
 */
function twilioHashName(algorithm) {
  if (!algorithm || String(algorithm).toUpperCase() === 'HMAC_SHA1') return 'sha1';
  if (String(algorithm).toUpperCase() === 'HMAC_SHA256') return 'sha256';
  return null;
}

/**
 * Reads `X-Twilio-Webhooks-Signature-Settings`.
 *
 * @param {string|undefined} header - e.g. `key=webhooks_sharedkey_x,algorithm=HMAC_SHA256`
 * @returns {{keyId: string|null, algorithm: string}}
 */
function twilioSignatureSettings(header) {
  const out = { keyId: null, algorithm: 'HMAC_SHA1' };
  for (const part of String(header || '').split(',')) {
    const at = part.indexOf('=');
    if (at === -1) continue;
    const name = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (name === 'algorithm' && value) out.algorithm = value;
    if (name === 'key' && value) out.keyId = value;
  }
  return out;
}

/**
 * @param {string} url - The exact public URL Twilio called (with query string).
 * @param {Record<string, string|string[]>} params - Parsed form fields (repeated fields as arrays).
 * @param {string} secret - Auth token or shared key secret.
 * @param {string} [algorithm] - HMAC_SHA1 (default) or HMAC_SHA256.
 * @returns {string} Base64 signature.
 */
function signTwilio(url, params, secret, algorithm) {
  const hashName = twilioHashName(algorithm);
  if (!hashName) throw new Error('Unsupported Twilio signature algorithm');
  const data = Object.keys(params || {})
    .sort()
    .reduce((acc, key) => {
      const value = params[key];
      const values = Array.isArray(value) ? [...new Set(value)].sort() : [value];
      return acc + values.map((v) => `${key}${v ?? ''}`).join('');
    }, String(url));
  return crypto.createHmac(hashName, String(secret)).update(Buffer.from(data, 'utf8')).digest('base64');
}

/**
 * Validates a Twilio webhook like the official validator.
 *
 * @param {string} url - Public URL with query string.
 * @param {Record<string, string|string[]>} params - Form fields; ignored for JSON bodies (`bodySHA256` in the URL).
 * @param {string|undefined} header - X-Twilio-Signature
 * @param {string|{authToken: string, keys?: Record<string, string>, settings?: string, rawBody?: Buffer}} credentials -
 *   The auth token, or the auth token plus shared webhook keys (id → secret), the
 *   X-Twilio-Webhooks-Signature-Settings header and the raw body (JSON requests).
 * @returns {boolean}
 */
function verifyTwilio(url, params, header, credentials) {
  const creds = typeof credentials === 'string' ? { authToken: credentials } : credentials || {};
  if (typeof header !== 'string' || !header) return false;
  const settings = twilioSignatureSettings(creds.settings);
  if (!twilioHashName(settings.algorithm)) return false;
  let secret = creds.authToken;
  if (creds.settings) {
    // A shared key signed it: only that key's secret is accepted.
    secret = settings.keyId && creds.keys ? creds.keys[settings.keyId] : null;
  }
  if (!secret) return false;
  const raw = String(url);
  let fields = params || {};
  if (raw.includes('bodySHA256')) {
    let expectedHash;
    try {
      expectedHash = new URL(raw).searchParams.get('bodySHA256') || '';
    } catch {
      return false;
    }
    const body = Buffer.isBuffer(creds.rawBody) ? creds.rawBody : Buffer.from(String(creds.rawBody ?? '{}'));
    const actual = crypto.createHash('sha256').update(body).digest('hex');
    if (!timingSafe(actual, expectedHash)) return false;
    fields = {};
  }
  const check = (candidate) => timingSafe(signTwilio(candidate, fields, secret, settings.algorithm), header);
  if ([removePort(raw), addPort(raw)].some(check)) return true;
  let normalized;
  try {
    normalized = new URL(raw).toString();
  } catch {
    return false;
  }
  const without = removePort(normalized);
  const withPort = addPort(normalized);
  return [without, withPort, withLegacyQuerystring(without), withLegacyQuerystring(withPort)].some(check);
}

module.exports = {
  timingSafe,
  signMeta,
  verifyMeta,
  verifyTelegram,
  signSeven,
  verifySeven,
  signTwilio,
  verifyTwilio,
  twilioSignatureSettings,
};
