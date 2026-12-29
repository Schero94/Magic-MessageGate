'use strict';

/**
 * One local HTTP server that imitates the provider APIs used by the adapters:
 *   /meta/<version>/...        WhatsApp Cloud API (Graph)
 *   /telegram/bot<token>/...   Telegram Bot API
 *   /seven/api/...             seven.io (hooks are kept per server, like the real account)
 *   /twilio/2010-04-01/...     Twilio Messaging
 *   /lookup/v2/PhoneNumbers/.. Twilio Lookup v2
 *   /content/v1/...            Twilio Content API (resources and reviews are kept per server)
 *   /messaging/v2/...          Twilio WhatsApp senders (`state.senders`)
 *
 * Responses follow the documented shapes. Tests queue special answers with
 * `fake.queue(route, answer)`; an answer is `{status, json, headers}`,
 * `{hang: true}` (never answers) or `{destroy: true}` (resets the socket).
 */
const http = require('http');

const ROUTES = [
  ['meta.media', 'GET', /^\/meta\/v\d+\.\d\/(9\d{6})$/],
  ['meta.mediaFile', 'GET', /^\/meta-cdn\/([A-Za-z0-9_-]+)$/],
  ['meta.uploadSession', 'POST', /^\/meta\/v\d+\.\d\/(\d+)\/uploads$/],
  ['meta.upload', 'POST', /^\/meta\/v\d+\.\d\/(upload:[A-Za-z0-9_=:.-]+)$/],
  ['telegram.sendPhoto', 'POST', /^\/telegram\/bot[^/]+\/sendPhoto$/],
  ['telegram.sendDocument', 'POST', /^\/telegram\/bot[^/]+\/sendDocument$/],
  ['telegram.getFile', 'POST', /^\/telegram\/bot[^/]+\/getFile$/],
  ['telegram.answerCallback', 'POST', /^\/telegram\/bot[^/]+\/answerCallbackQuery$/],
  ['telegram.file', 'GET', /^\/telegram\/file\/bot[^/]+\/(.+)$/],
  ['seven.hlr', 'GET', /^\/seven\/api\/lookup\/hlr$/],
  ['seven.hooksList', 'GET', /^\/seven\/api\/hooks$/],
  ['seven.hooksCreate', 'POST', /^\/seven\/api\/hooks$/],
  ['seven.hooksDelete', 'DELETE', /^\/seven\/api\/hooks$/],
  ['twilio.content', 'POST', /^\/content\/v1\/Content$/],
  ['twilio.contentDelete', 'DELETE', /^\/content\/v1\/Content\/(HX[0-9a-f]{32})$/],
  ['twilio.review', 'POST', /^\/content\/v1\/Content\/(HX[0-9a-f]{32})\/ApprovalRequests\/whatsapp$/],
  ['twilio.reviewStatus', 'GET', /^\/content\/v1\/Content\/(HX[0-9a-f]{32})\/ApprovalRequests$/],
  ['twilio.contents', 'GET', /^\/content\/v1\/ContentAndApprovals$/],
  ['twilio.senders', 'GET', /^\/messaging\/v2\/Channels\/Senders$/],
  ['twilio.senderUpdate', 'POST', /^\/messaging\/v2\/Channels\/Senders\/(XE[0-9a-f]{32})$/],
  [
    'twilio.media',
    'GET',
    /^\/twilio\/2010-04-01\/Accounts\/AC[0-9a-f]{32}\/Messages\/MM[0-9a-f]{32}\/Media\/(ME[0-9a-f]{32})$/,
  ],
  ['twilio.cdn', 'GET', /^\/twilio-cdn\/([A-Za-z0-9_-]+)$/],
  ['hook.receive', 'POST', /^\/hook$/],
  ['meta.send', 'POST', /^\/meta\/v\d+\.\d\/(\d+)\/messages$/],
  ['meta.info', 'GET', /^\/meta\/v\d+\.\d\/(\d+)$/],
  ['meta.templates', 'GET', /^\/meta\/v\d+\.\d\/(\d+)\/message_templates$/],
  ['meta.submit', 'POST', /^\/meta\/v\d+\.\d\/(\d+)\/message_templates$/],
  ['meta.oauth', 'GET', /^\/meta\/v\d+\.\d\/oauth\/access_token$/],
  ['meta.subscribe', 'POST', /^\/meta\/v\d+\.\d\/(\d+)\/subscribed_apps$/],
  ['meta.register', 'POST', /^\/meta\/v\d+\.\d\/(\d+)\/register$/],
  ['meta.smbSync', 'POST', /^\/meta\/v\d+\.\d\/(\d+)\/smb_app_data$/],
  ['telegram.send', 'POST', /^\/telegram\/bot[^/]+\/sendMessage$/],
  ['telegram.sendPoll', 'POST', /^\/telegram\/bot[^/]+\/sendPoll$/],
  ['telegram.getMe', 'POST', /^\/telegram\/bot[^/]+\/getMe$/],
  ['telegram.getMe', 'GET', /^\/telegram\/bot[^/]+\/getMe$/],
  ['telegram.setWebhook', 'POST', /^\/telegram\/bot[^/]+\/setWebhook$/],
  ['seven.send', 'POST', /^\/seven\/api\/sms$/],
  ['seven.balance', 'GET', /^\/seven\/api\/balance$/],
  ['twilio.send', 'POST', /^\/twilio\/2010-04-01\/Accounts\/(AC[0-9a-f]{32})\/Messages\.json$/],
  ['twilio.account', 'GET', /^\/twilio\/2010-04-01\/Accounts\/(AC[0-9a-f]{32})\.json$/],
  ['twilio.lookup', 'GET', /^\/lookup\/v2\/PhoneNumbers\/([^/?]+)$/],
];

let counter = 0;
const hex = (n) => n.toString(16).padStart(32, '0');

/** Small valid files for media downloads. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPEG_WITH_EXIF = Buffer.concat([
  Buffer.from([0xff, 0xd8]),
  Buffer.from([0xff, 0xe1, 0x00, 0x0d]),
  Buffer.from('Exif\u0000\u0000GPS!!', 'latin1'),
  Buffer.from([0xff, 0xdb, 0x00, 0x04, 0x00, 0x00]),
  Buffer.from([0xff, 0xda, 0x00, 0x02, 0x11, 0x22]),
  Buffer.from([0xff, 0xd9]),
]);

const twilioError = (status, code) => ({
  status,
  json: { code, status, message: 'synthetic', more_info: 'synthetic' },
});

/** Highest `{{n}}` and all numbers used in a Content resource. */
const placeholders = (types) => new Set([...JSON.stringify(types).matchAll(/\{\{(\d+)\}\}/g)].map((m) => m[1]));

/**
 * What Twilio checks when a WhatsApp message names a Content resource:
 * it exists (21655) and every variable has a usable value (21656).
 *
 * @param {object} form
 * @param {Map<string, object>} contents
 * @returns {object|null} Error answer.
 */
function checkContent(form, contents) {
  if (!form.ContentSid || !String(form.To).startsWith('whatsapp:')) return null;
  const content = contents.get(form.ContentSid);
  if (!content) return twilioError(400, 21655);
  const values = JSON.parse(form.ContentVariables || '{}');
  const needed = [...placeholders(content.types)].sort();
  const usable = Object.values(values).every((v) => typeof v === 'string' && v.trim() && !/[\n\t]| {5}/.test(v));
  return usable && JSON.stringify(Object.keys(values).sort()) === JSON.stringify(needed)
    ? null
    : twilioError(400, 21656);
}

/** Default (successful) answers, shaped like the providers' documentation. */
const DEFAULTS = {
  'hook.receive': () => ({ status: 204, json: undefined }),
  'meta.media': (req) => ({
    status: 200,
    json: {
      messaging_product: 'whatsapp',
      url: `http://${req.headers.host}/meta-cdn/${req.match[1]}`,
      mime_type: 'image/jpeg',
      sha256: 'x',
      file_size: JPEG_WITH_EXIF.length,
      id: req.match[1],
    },
  }),
  'meta.mediaFile': () => ({ status: 200, body: JPEG_WITH_EXIF, type: 'image/jpeg' }),
  'meta.uploadSession': () => ({ status: 200, json: { id: 'upload:MTphdHRhY2htZW50' } }),
  'meta.upload': () => ({ status: 200, json: { h: '4::aW1hZ2UvanBlZw==:ARZ' } }),
  'telegram.sendPhoto': () => ({ status: 200, json: { ok: true, result: { message_id: ++counter } } }),
  'telegram.sendDocument': () => ({ status: 200, json: { ok: true, result: { message_id: ++counter } } }),
  'telegram.getFile': (req) => ({
    status: 200,
    json: { ok: true, result: { file_id: req.json?.file_id, file_path: 'photos/file_1.png', file_size: PNG.length } },
  }),
  'telegram.answerCallback': () => ({ status: 200, json: { ok: true, result: true } }),
  'telegram.file': () => ({ status: 200, body: PNG, type: 'image/png' }),
  'seven.hlr': (req) => {
    const number = new URL(`http://x${req.url}`).searchParams.get('number');
    const inactive = number === '4915550000008';
    return {
      status: 200,
      json: {
        status: true,
        status_message: 'success',
        lookup_outcome: true,
        international_format_number: number,
        valid_number: inactive ? 'not_valid' : 'valid',
        reachable: inactive ? 'bad_number' : 'reachable',
        ported: 'assumed_not_ported',
        roaming: 'not_roaming',
        current_carrier: { network_code: '26203', name: 'Synthetic Mobile', country: 'DE', network_type: 'mobile' },
      },
    };
  },
  'twilio.content': (req) => {
    const sid = `HX${hex(++counter)}`;
    req.state.contents.set(sid, { ...req.json, sid });
    return { status: 201, json: { ...req.json, sid } };
  },
  'twilio.contentDelete': (req) =>
    req.state.contents.delete(req.match[1]) ? { status: 204, json: undefined } : twilioError(404, 20404),
  'twilio.review': (req) => {
    const content = req.state.contents.get(req.match[1]);
    if (!content) return twilioError(404, 20404);
    content.approval = { ...req.json, content_type: Object.keys(content.types)[0], status: 'received' };
    return { status: 201, json: { ...content.approval, rejection_reason: '' } };
  },
  'twilio.reviewStatus': (req) => {
    const content = req.state.contents.get(req.match[1]);
    if (!content) return twilioError(404, 20404);
    return { status: 200, json: { sid: content.sid, whatsapp: { rejection_reason: '', ...content.approval } } };
  },
  'twilio.contents': (req) => ({
    status: 200,
    json: {
      contents: [...req.state.contents.values()].map(({ approval, ...content }) => ({
        ...content,
        approval_requests: approval || { status: 'unsubmitted' },
      })),
      meta: { next_page_url: null, key: 'contents' },
    },
  }),
  'twilio.senders': (req) => ({
    status: 200,
    json: { senders: req.state.senders, meta: { next_page_url: null, key: 'senders' } },
  }),
  'twilio.senderUpdate': (req) => {
    const sender = req.state.senders.find((x) => x.sid === req.match[1]);
    if (!sender) return twilioError(404, 20404);
    sender.webhook = { ...sender.webhook, ...req.json.webhook };
    return { status: 202, json: sender };
  },
  'twilio.media': (req) => ({
    status: 302,
    headers: { location: `http://${req.headers.host}/twilio-cdn/${req.match[1]}` },
    json: undefined,
  }),
  'twilio.cdn': () => ({ status: 200, body: PNG, type: 'image/png' }),
  'meta.send': (req) => ({
    status: 200,
    json: {
      messaging_product: 'whatsapp',
      contacts: [{ input: req.json?.to, wa_id: req.json?.to }],
      messages: [{ id: `wamid.FAKE${++counter}` }],
    },
  }),
  'meta.info': () => ({
    status: 200,
    json: {
      display_phone_number: '+49 30 000000',
      verified_name: 'Synthetic Shop',
      quality_rating: 'GREEN',
      id: '1234567890',
    },
  }),
  'meta.templates': () => ({ status: 200, json: { data: [], paging: {} } }),
  'meta.submit': () => ({
    status: 200,
    json: { id: String(900000 + ++counter), status: 'PENDING', category: 'UTILITY' },
  }),
  'meta.oauth': () => ({
    status: 200,
    json: { access_token: 'EAAsynthetic-business-token-0001', token_type: 'bearer' },
  }),
  'meta.subscribe': () => ({ status: 200, json: { success: true } }),
  'meta.register': () => ({ status: 200, json: { success: true } }),
  'meta.smbSync': () => ({ status: 200, json: { success: true } }),
  'telegram.send': (req) => ({
    status: 200,
    json: { ok: true, result: { message_id: ++counter, chat: { id: Number(req.json?.chat_id) }, date: 1 } },
  }),
  'telegram.sendPoll': (req) => ({
    status: 200,
    json: {
      ok: true,
      result: {
        message_id: ++counter,
        chat: { id: Number(req.json?.chat_id), type: 'private' },
        date: 1,
        poll: { id: `59000000000${counter}`, question: req.json?.question },
      },
    },
  }),
  'telegram.getMe': () => ({
    status: 200,
    json: { ok: true, result: { id: 1, is_bot: true, username: 'synthetic_test_bot' } },
  }),
  'telegram.setWebhook': () => ({ status: 200, json: { ok: true, result: true } }),
  'seven.send': () => ({
    status: 200,
    json: {
      success: '100',
      total_price: 0.075,
      balance: 10,
      messages: [{ id: String(77000 + ++counter), success: true, error: null }],
    },
  }),
  'seven.balance': () => ({ status: 200, json: { amount: 12.5, currency: 'EUR' } }),
  // docs.seven.io/en/rest-api/endpoints/webhooks: list `{success, code, hooks}`,
  // create/delete `{success, code, id, error_message}`.
  'seven.hooksList': (req) => ({
    status: 200,
    json: { success: true, code: null, hooks: req.state.hooks.map((h) => ({ ...h })) },
  }),
  'seven.hooksCreate': (req) => {
    const id = 12000 + req.state.hooks.length + req.state.hookSeq++;
    req.state.hooks.push({
      id: String(id),
      target_url: req.form?.target_url,
      headers: '',
      event_type: req.form?.event_type,
      event_filter: req.form?.event_filter || null,
      request_method: req.form?.request_method || 'POST',
      enabled: true,
      created: '2026-11-24 10:00:00',
    });
    return { status: 200, json: { success: true, code: null, id, error_message: null } };
  },
  'seven.hooksDelete': (req) => {
    const at = req.state.hooks.findIndex((h) => h.id === String(req.form?.id));
    if (at < 0)
      return { status: 200, json: { success: false, code: 'not_found', id: null, error_message: 'Not found' } };
    const [hook] = req.state.hooks.splice(at, 1);
    return { status: 200, json: { success: true, code: null, id: Number(hook.id), error_message: null } };
  },
  'twilio.send': (req) =>
    checkContent(req.form, req.state.contents) || {
      status: 201,
      json: { sid: `SM${hex(++counter)}`, status: 'queued' },
    },
  'twilio.account': () => ({ status: 200, json: { status: 'active' } }),
  'twilio.lookup': (req) => ({
    status: 200,
    json: {
      phone_number: decodeURIComponent(req.match[1]),
      valid: true,
      line_type_intelligence: { type: 'mobile', error_code: null },
    },
  }),
};

/**
 * @returns {Promise<{url: string, requests: object[], queue: Function, count: Function, reset: Function, close: Function}>}
 */
async function startFakeProviders() {
  const queues = new Map();
  const handlers = new Map();
  const requests = [];
  const hanging = [];
  const state = { delayMs: 0, hooks: [], hookSeq: 0, contents: new Map(), senders: [] };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const path = req.url.split('?')[0];
      let route = null;
      let match = null;
      for (const [name, method, pattern] of ROUTES) {
        const m = pattern.exec(path);
        if (m && method === req.method) {
          route = name;
          match = m;
          break;
        }
      }
      let json;
      try {
        json = raw ? JSON.parse(raw) : null;
      } catch {
        json = null;
      }
      const form = (req.headers['content-type'] || '').includes('x-www-form-urlencoded')
        ? Object.fromEntries(new URLSearchParams(raw))
        : null;
      const record = { route, method: req.method, url: req.url, headers: req.headers, raw, json, form, match };
      requests.push(record);
      Object.defineProperty(record, 'state', { value: state, enumerable: false });
      if (!route) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"error":"not found"}');
        return;
      }
      const queued = queues.get(route);
      const answer =
        queued && queued.length ? queued.shift() : handlers.get(route)?.(record) || DEFAULTS[route](record);
      if (answer.hang) {
        hanging.push(res);
        return;
      }
      if (answer.destroy) {
        req.socket.destroy();
        return;
      }
      const reply = () => {
        // Binary answers over the JSON control channel arrive as base64.
        if (answer.base64) answer.body = Buffer.from(answer.base64, 'base64');
        if (answer.body) {
          res.writeHead(answer.status, {
            'content-type': answer.type || 'application/octet-stream',
            'content-length': String(answer.body.length),
            ...(answer.headers || {}),
          });
          res.end(answer.body);
          return;
        }
        res.writeHead(answer.status, { 'content-type': 'application/json', ...(answer.headers || {}) });
        res.end(answer.json === undefined ? '' : JSON.stringify(answer.json));
      };
      const delay = answer.delayMs ?? state.delayMs;
      if (delay) setTimeout(reply, delay);
      else reply();
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  // Node closes an idle connection after 5 s. A sender on a slow computer may
  // reuse it at that very moment and gets ECONNRESET, which is an unknown
  // outcome: the message rightly ends as `uncertain` and is not sent again.
  // Tests that want this answer with `destroy`; it must not happen by chance.
  server.keepAliveTimeout = 120_000;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    requests,
    providers: {
      meta: { baseUrl: `${url}/meta`, timeoutMs: 1500 },
      telegram: { baseUrl: `${url}/telegram`, timeoutMs: 1500 },
      seven: { baseUrl: `${url}/seven`, timeoutMs: 1500 },
      twilio: {
        baseUrl: `${url}/twilio`,
        lookupBaseUrl: `${url}/lookup`,
        contentBaseUrl: `${url}/content`,
        messagingBaseUrl: `${url}/messaging`,
        timeoutMs: 1500,
      },
    },
    /** @param {string} route @param {object} answer */
    queue(route, answer) {
      if (!queues.has(route)) queues.set(route, []);
      queues.get(route).push(answer);
    },
    /** @param {string} route @param {(request: object) => object|undefined} fn - Answer that depends on the request. */
    handle(route, fn) {
      handlers.set(route, fn);
    },
    /** @param {number} ms - Latency for every default answer. */
    setDelay(ms) {
      state.delayMs = ms;
    },
    /** Hung requests (for tests that kill a process mid-request). */
    hanging,
    /** seven.io hooks registered on this fake account (shape of GET /api/hooks). */
    sevenHooks: state.hooks,
    /** Content resources at the fake Twilio, by SID; `approval` is the review. */
    twilioContents: state.contents,
    twilioSenders: state.senders,
    count: (route) => requests.filter((r) => r.route === route).length,
    of: (route) => requests.filter((r) => r.route === route),
    reset() {
      queues.clear();
      handlers.clear();
      requests.length = 0;
      state.delayMs = 0;
      state.hooks.length = 0;
      state.contents.clear();
      state.senders.length = 0;
    },
    close: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

module.exports = { startFakeProviders, PNG, JPEG_WITH_EXIF };
