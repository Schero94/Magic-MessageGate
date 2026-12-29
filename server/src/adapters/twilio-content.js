'use strict';

/**
 * WhatsApp messages as Twilio Content resources. Pure functions; the HTTP
 * calls are in `twilio.js`.
 *
 * Sources (read 2026-12-29):
 * - https://www.twilio.com/docs/content/whatsappcard : body, footer, media or
 *   header_text, buttons. Body, header and the end of a URL take variables;
 *   footer, URL titles and phone numbers do not. Quick reply titles take them
 *   only inside the 24-hour window. Without approval at most three quick
 *   replies or one URL button.
 * - https://www.twilio.com/docs/content/twiliolist-picker : lists exist only
 *   inside the window and may consist of variables entirely.
 * - https://www.twilio.com/docs/content/using-variables-with-content-api : at
 *   most 100 variables, numbered without gaps.
 * - https://www.twilio.com/docs/api/errors/21656 : a value must not be empty
 *   and must not contain new lines, tabs or more than four spaces in a row.
 * - https://www.twilio.com/docs/content/twilio-media : a variable media
 *   address needs its domain in the template and a sample with a file suffix.
 */
const crypto = require('node:crypto');
const engine = require('../utils/template-engine');

/** Twilio's status names (Content API ApprovalRequests) as MessageGate shows them. */
const REVIEW_STATUS = Object.freeze({
  unsubmitted: 'DRAFT',
  received: 'PENDING',
  pending: 'PENDING',
  approved: 'APPROVED',
  rejected: 'REJECTED',
  paused: 'PAUSED',
  disabled: 'DISABLED',
});

/** A message body sent without a Content resource (https://www.twilio.com/docs/api/errors/21617). */
const TWILIO_BODY_MAX = 1600;
const CARD_BODY_MAX = 1024;
/** Variables left for the lines of a text, so that buttons and header always fit into 100. */
const MAX_LINES = 60;

/**
 * How a variable of a template is filled. Names of template variables start
 * with a letter or digit, so the marks below cannot clash with one.
 */
const MEDIA = '@media';
const CODE = '#';
const FIXED = '=';

/**
 * Splits an address into the part that stands in the Content resource and the
 * part that may change.
 *
 * @param {string} url
 * @returns {{base: string, rest: string}|null} `base` ends with a slash.
 */
function splitUrl(url) {
  try {
    const { origin, href } = new URL(url);
    return { base: `${origin}/`, rest: href.slice(origin.length + 1) };
  } catch {
    return null;
  }
}

/**
 * Collects numbered variables.
 *
 * @returns {{add: (value: string, order?: string) => string, values: Record<string, string>, order: string[]}}
 */
function numbering() {
  const values = {};
  const order = [];
  return {
    values,
    order,
    add(value, slot = '') {
      order.push(slot);
      values[String(order.length)] = value;
      return `{{${order.length}}}`;
    },
  };
}

/**
 * Content resource of a WhatsApp template for Meta's review through Twilio.
 *
 * @param {{content: object, parameterFormat: string, variables: Array<{name: string, example?: string}>}} template
 * @param {string|null} mediaUrl - Public address of the header sample file.
 * @returns {{types: object, variables: Record<string, string>, order: string[], mediaBase: string|null}}
 *   `order`: what fills variable 1, 2, … (`contentVariables`); `mediaBase`: domain every header file must be on
 */
function templateContent(template, mediaUrl) {
  const c = template.content;
  const format = template.parameterFormat;
  const { add, values, order } = numbering();
  const example = (name) => template.variables.find((v) => v.name === name)?.example || 'Sample';
  const numbered = (text) => {
    const used = new Map();
    return engine.fillRaw(text, format, (name) => {
      if (!used.has(name)) used.set(name, add(example(name), name));
      return used.get(name);
    });
  };

  const body = numbered(c.body);
  const headerText = c.header?.format === 'TEXT' ? numbered(c.header.text) : null;
  let mediaBase = null;
  let media = null;
  if (mediaUrl) {
    const { base, rest } = splitUrl(mediaUrl);
    mediaBase = base;
    media = [`${base}${add(rest, MEDIA)}`];
  }
  const actions = (c.buttons || []).map((b) => {
    if (b.type === 'URL') return { type: 'URL', title: b.text, url: numbered(b.url) };
    if (b.type === 'PHONE_NUMBER') return { type: 'PHONE_NUMBER', title: b.text, phone: b.phone };
    if (b.type === 'COPY_CODE') {
      const code = b.value ? add(b.value, `${FIXED}${b.value}`) : add(example(b.variable), `${CODE}${b.variable}`);
      return { type: 'COPY_CODE', code };
    }
    // Without a payload Meta returns the title, so Twilio does the same.
    return { type: 'QUICK_REPLY', title: b.text, id: b.payload || b.text };
  });

  let types;
  if (!headerText && !c.footer && !actions.length)
    types = media ? { 'twilio/media': { body, media } } : { 'twilio/text': { body } };
  else
    types = {
      'whatsapp/card': {
        body,
        ...(media ? { media } : {}),
        ...(headerText ? { header_text: headerText } : {}),
        ...(c.footer ? { footer: c.footer } : {}),
        ...(actions.length ? { actions } : {}),
      },
    };
  return { types, variables: values, order, mediaBase };
}

/**
 * Values for an approved Content resource. Twilio refuses an empty value and
 * would fill a missing one with the sample, so both are errors here.
 *
 * @param {{order: string[], mediaBase?: string|null}} approval
 * @param {Record<string, string>} values - Cleaned template variables.
 * @param {string|null} mediaUrl - Header file of this message.
 * @returns {{contentVariables: Record<string, string>}|{code: string, field: string}}
 */
function contentVariables({ order, mediaBase }, values, mediaUrl) {
  const out = {};
  for (const [index, slot] of order.entries()) {
    let value;
    let field = slot;
    if (slot === MEDIA) {
      const file = mediaUrl ? splitUrl(mediaUrl) : null;
      if (!file || file.base !== mediaBase) return { code: 'ATTACHMENT_UNSUPPORTED', field: 'attachment' };
      value = file.rest;
    } else if (slot.startsWith(FIXED)) value = slot.slice(FIXED.length);
    else {
      const code = slot.startsWith(CODE);
      field = code ? slot.slice(CODE.length) : slot;
      value = engine.whatsappParam(values[field] ?? '');
      if (code) value = value.slice(0, 15);
    }
    if (!value.trim()) return { code: 'MISSING_VARIABLE', field };
    out[String(index + 1)] = value;
  }
  return { contentVariables: out };
}

/**
 * Text whose lines are variables: a value may not contain a line break, and
 * the layout of the lines is what makes one Content resource differ from
 * another.
 *
 * @param {string} text
 * @param {(value: string) => string} add
 * @returns {string}
 */
function lines(text, add) {
  const all = String(text).split(/\r?\n/);
  const rows = all.length > MAX_LINES ? [...all.slice(0, MAX_LINES - 1), all.slice(MAX_LINES - 1).join(' ')] : all;
  return rows
    .map((row) => engine.whatsappParam(row).trim())
    .map((row) => (row ? add(row) : ''))
    .join('\n');
}

/**
 * Header, text and footer in one body, for a list that has no place for
 * them. The text matters most, so it stays complete.
 *
 * @param {{text: string, header?: {text?: string}, footer?: string}} payload
 * @returns {string}
 */
function joinedBody({ text, header, footer }) {
  const variants = [
    [header?.text, text, footer],
    [header?.text, text],
  ].map((parts) => parts.filter(Boolean).join('\n\n'));
  return variants.find((body) => body.length <= CARD_BODY_MAX) || text;
}

/**
 * Content resource for a message with buttons, a link or a list inside the
 * 24-hour window. Everything Twilio lets vary is a variable, so messages of
 * the same form share one resource (`shape`). Its samples are neutral words:
 * nothing a contact was told is stored in a resource that others can read.
 *
 * @param {{kind: 'buttons'|'list'|'cta', text: string, header?: object, footer?: string, buttons?: Array<{id: string, title: string, description?: string}>, label?: string, link?: {title: string, url: string}}} payload
 * @returns {{shape: string, types: object, samples: Record<string, string>, contentVariables: Record<string, string>}}
 */
function windowContent(payload) {
  const { add, values } = numbering();
  const one = (value) => add(engine.whatsappParam(value).trim());
  let types;
  if (payload.kind === 'list') {
    types = {
      'twilio/list-picker': {
        body: lines(joinedBody(payload), add),
        button: one(payload.label),
        items: payload.buttons.map((b) => ({
          id: one(b.id),
          item: one(b.title),
          ...(b.description ? { description: one(b.description) } : {}),
        })),
      },
    };
  } else {
    const { header, footer, link } = payload;
    const file = header?.link ? splitUrl(header.link) : null;
    const target = link ? splitUrl(link.url) : null;
    types = {
      'whatsapp/card': {
        body: lines(payload.text, add),
        ...(header?.text ? { header_text: one(header.text) } : {}),
        ...(file ? { media: [`${file.base}${add(file.rest)}`] } : {}),
        ...(footer ? { footer } : {}),
        actions: link
          ? [{ type: 'URL', title: link.title, url: target?.rest ? `${target.base}${add(target.rest)}` : link.url }]
          : payload.buttons.map((b) => ({ type: 'QUICK_REPLY', title: one(b.title), id: one(b.id) })),
      },
    };
  }
  // A media sample needs an address with a file suffix; the others are only words.
  const media = types['whatsapp/card']?.media?.[0] || '';
  const samples = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, media.endsWith(`{{${key}}}`) ? value : `Sample ${key}`])
  );
  const shape = crypto.createHash('sha256').update(JSON.stringify(types)).digest('hex');
  return { shape, types, samples, contentVariables: values };
}

/** Message forms of the 24-hour window that need a Content resource. */
const NEEDS_CONTENT = new Set(['buttons', 'list', 'cta']);

module.exports = {
  REVIEW_STATUS,
  TWILIO_BODY_MAX,
  NEEDS_CONTENT,
  templateContent,
  contentVariables,
  windowContent,
};
