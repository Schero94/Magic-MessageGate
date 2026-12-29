'use strict';

/**
 * Template rendering for WhatsApp, Telegram and SMS.
 *
 * Placeholders: named `{{first_name}}` (lowercase letters, digits after the
 * first character, underscores) or positional `{{1}}`, matching Meta's
 * `parameter_format` (https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview.md).
 * Variables are plain text only: control characters are removed, and for
 * Telegram (parse_mode HTML) they are HTML-escaped so a variable can never
 * inject markup. WhatsApp body parameters may not contain new lines, tabs or
 * more than four consecutive spaces, so those are normalised.
 */
const { z } = require('zod');
const { numberedAnswers, TELEGRAM_CAPTION } = require('../shared/compose.mjs');

const NAMED = /\{\{\s*([a-z][a-z0-9_]{0,59})\s*\}\}/g;
const POSITIONAL = /\{\{\s*([1-9][0-9]?)\s*\}\}/g;
// eslint-disable-next-line no-control-regex -- strips C0 controls, DEL, zero-width and bidi override characters
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;
const GSM7 =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXT = '^{}\\[~]|€';

/**
 * Lists the placeholders used in a text, in order of first appearance.
 *
 * @param {string} text
 * @param {'named'|'positional'} format
 * @returns {string[]}
 */
function placeholders(text, format) {
  const re = format === 'positional' ? POSITIONAL : NAMED;
  const found = [];
  for (const match of String(text || '').matchAll(re)) {
    if (!found.includes(match[1])) found.push(match[1]);
  }
  return found;
}

/**
 * Collects every placeholder of a template's content.
 *
 * @param {{channel: string, parameterFormat?: string, content: object}} template
 * @returns {string[]}
 */
function templateVariables(template) {
  const format = template.parameterFormat === 'positional' ? 'positional' : 'named';
  const c = template.content || {};
  const texts = [c.header?.format === 'TEXT' ? c.header.text : '', c.body, c.title, c.text, c.poll?.question];
  for (const button of c.buttons || []) {
    if (button.type === 'URL') texts.push(button.url);
    if (button.type === 'COPY') texts.push(button.value);
  }
  const names = [];
  for (const text of texts) {
    for (const name of placeholders(text, format)) if (!names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Builds the zod schema for a template's variable definitions.
 *
 * @param {Array<{name: string, required?: boolean, maxLength?: number}>} definitions
 * @returns {import('zod').ZodObject<any>}
 */
function variablesSchema(definitions) {
  const shape = {};
  for (const def of definitions || []) {
    const max = Math.min(Math.max(Number(def.maxLength) || 1024, 1), 1024);
    let field = z.union([z.string(), z.number(), z.boolean()]).transform(String).pipe(z.string().max(max));
    if (def.required !== false) field = field.refine((v) => v.trim().length > 0, { message: 'required' });
    else field = field.optional();
    shape[def.name] = field;
  }
  return z.object(shape).strict();
}

/**
 * Removes control and bidi-override characters.
 *
 * @param {string} value
 * @returns {string}
 */
const clean = (value) => String(value ?? '').replace(CONTROL, '');

/**
 * @param {string} value
 * @returns {string}
 */
const escapeHtml = (value) =>
  String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * WhatsApp parameter text rules: no new lines or tabs, at most four spaces in a row.
 *
 * @param {string} value
 * @returns {string}
 */
const whatsappParam = (value) =>
  clean(value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {5,}/g, '    ');

/**
 * Replaces placeholders in a text.
 *
 * @param {string} text
 * @param {Record<string,string>} values
 * @param {'named'|'positional'} format
 * @param {(v: string) => string} [encode]
 * @returns {string}
 */
function fill(text, values, format, encode = (v) => v) {
  const re = format === 'positional' ? POSITIONAL : NAMED;
  return String(text || '').replace(re, (_, name) => encode(values[name] ?? ''));
}

/**
 * Replaces placeholders with the result of `replace(name)` (no value lookup).
 *
 * @param {string} text
 * @param {'named'|'positional'} format
 * @param {(name: string) => string} replace
 * @returns {string}
 */
function fillRaw(text, format, replace) {
  const re = format === 'positional' ? POSITIONAL : NAMED;
  return String(text || '').replace(re, (_, name) => replace(name));
}

/**
 * SMS length: GSM-7 (160/153) or UCS-2 (70/67) segments.
 *
 * @param {string} text
 * @returns {{encoding: 'GSM-7'|'UCS-2', characters: number, segments: number}}
 */
function smsSegments(text) {
  const value = String(text || '');
  let units = 0;
  let gsm = true;
  for (const ch of value) {
    if (GSM7.includes(ch)) units += 1;
    else if (GSM7_EXT.includes(ch)) units += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) return { encoding: 'GSM-7', characters: units, segments: units <= 160 ? 1 : Math.ceil(units / 153) };
  const chars = [...value].reduce((n, ch) => n + (ch.codePointAt(0) > 0xffff ? 2 : 1), 0);
  return { encoding: 'UCS-2', characters: chars, segments: chars <= 70 ? 1 : Math.ceil(chars / 67) };
}

/**
 * Visible length of Telegram HTML (tags removed, entities counted as one).
 *
 * @param {string} html
 * @returns {number}
 */
const telegramVisibleLength = (html) =>
  [
    ...String(html)
      .replace(/<[^>]*>/g, '')
      .replace(/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/gi, '_'),
  ].length;

/**
 * Cuts a text to at most `max` UTF-16 code units without splitting a
 * surrogate pair (an emoji cut in half is an invalid string that providers
 * reject or render as a replacement character).
 *
 * @param {string} value
 * @param {number} max
 * @returns {string}
 */
function safeSlice(value, max) {
  const text = String(value ?? '');
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/**
 * Shortens escaped Telegram text (no tags, only `&amp;`-style entities) to
 * `max` visible characters without cutting an entity in half, which the Bot
 * API would refuse with "can't parse entities". Text with tags is returned
 * unchanged: templates are length-checked when they are rendered.
 *
 * @param {string} html
 * @param {number} max - Visible characters (entities count as one).
 * @returns {string}
 */
function truncateTelegramText(html, max) {
  const value = String(html ?? '');
  if (/<[^>]*>/.test(value) || telegramVisibleLength(value) <= max) return value;
  const tokens = value.match(/&(?:#\d+|#x[0-9a-f]+|[a-z]+);|[\s\S]/giu) || [];
  return tokens.slice(0, max).join('');
}

/**
 * Checks the variables of a message and removes control characters.
 *
 * @param {{variables: Array<object>}} template
 * @param {Record<string, unknown>} input
 * @returns {Record<string, string>}
 * @throws {{code: 'MISSING_VARIABLE'|'INVALID_VARIABLE', details: object}}
 */
function valuesOf(template, input) {
  const parsed = variablesSchema(template.variables).safeParse(input || {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = String(issue?.path?.[0] ?? '');
    const given = input && Object.prototype.hasOwnProperty.call(input, field) ? input[field] : undefined;
    const missing =
      issue?.code !== 'unrecognized_keys' && (given === undefined || given === null || issue?.message === 'required');
    const error = new Error(missing ? 'MISSING_VARIABLE' : 'INVALID_VARIABLE');
    error.code = missing ? 'MISSING_VARIABLE' : 'INVALID_VARIABLE';
    error.details = { field: field.slice(0, 60) };
    throw error;
  }
  return Object.fromEntries(Object.entries(parsed.data).map(([k, v]) => [k, clean(v)]));
}

/**
 * Validates variables and renders a template for its channel.
 *
 * @param {{channel: string, key: string, language: string, parameterFormat?: string, content: object, variables: Array<object>}} template
 * @param {Record<string, unknown>} input
 * @param {{headerMedia?: {link: string, filename?: string}|null, session?: string|null, pollAsButtons?: boolean}} [options] -
 *   `headerMedia`: WhatsApp media header for this message (attachment or the template's default file);
 *   `session`: send the WhatsApp content as a message inside the 24-hour window (`whatsappSessionForm`);
 *   `pollAsButtons`: Telegram inline buttons instead of a poll whose votes would not be reported.
 * @returns {{payload: object, preview: string, tail?: string, sms?: object}} `tail`: numbered answers of an SMS, part of the text
 * @throws {{code: 'MISSING_VARIABLE'|'INVALID_VARIABLE', details: object}}
 */
function render(template, input, options = {}) {
  const format = template.parameterFormat === 'positional' ? 'positional' : 'named';
  const values = valuesOf(template, input);
  const c = template.content || {};

  if (template.channel === 'whatsapp' && options.session) return renderSession(c, values, format, options);

  if (template.channel === 'whatsapp') {
    const param = (name) =>
      format === 'named'
        ? { type: 'text', parameter_name: name, text: whatsappParam(values[name] ?? '') }
        : { type: 'text', text: whatsappParam(values[name] ?? '') };
    const components = [];
    if (c.header?.format === 'TEXT') {
      const names = placeholders(c.header.text, format);
      if (names.length) components.push({ type: 'header', parameters: names.map(param) });
    } else if (c.header && ['IMAGE', 'DOCUMENT', 'VIDEO'].includes(c.header.format)) {
      const kind = c.header.format.toLowerCase();
      let media = null;
      if (options.headerMedia?.link) {
        media = { link: options.headerMedia.link };
        if (kind === 'document' && options.headerMedia.filename) media.filename = options.headerMedia.filename;
      } else if (c.header.mediaId) {
        media = { id: String(c.header.mediaId) };
      }
      if (media) components.push({ type: 'header', parameters: [{ type: kind, [kind]: media }] });
    }
    const bodyNames = placeholders(c.body, format);
    if (bodyNames.length) components.push({ type: 'body', parameters: bodyNames.map(param) });
    if (c.otp && bodyNames.length) {
      // Authentication template (imported from Meta): the one-time password
      // goes into the body and into the OTP button, which Meta stores as a
      // URL button at index 0. Codes have at most 15 characters.
      // https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/authentication-templates/copy-code-button-authentication-templates
      const code = whatsappParam(values[bodyNames[0]] ?? '');
      if (code.length > 15) {
        const error = new Error('INVALID_VARIABLE');
        error.code = 'INVALID_VARIABLE';
        error.details = { field: bodyNames[0], reason: 'too_long' };
        throw error;
      }
      components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] });
    }
    (c.buttons || []).forEach((button, index) => {
      if (button.type === 'URL') {
        const names = placeholders(button.url, format);
        if (names.length) {
          components.push({
            type: 'button',
            sub_type: 'url',
            index: String(index),
            parameters: [{ type: 'text', text: whatsappParam(values[names[0]] ?? '') }],
          });
        }
      }
      if (button.type === 'QUICK_REPLY' && button.payload) {
        components.push({
          type: 'button',
          sub_type: 'quick_reply',
          index: String(index),
          parameters: [{ type: 'payload', payload: button.payload }],
        });
      }
      if (button.type === 'COPY_CODE' && (button.variable || button.value)) {
        const code = button.variable ? (values[button.variable] ?? '') : button.value;
        components.push({
          type: 'button',
          sub_type: 'copy_code',
          index: String(index),
          parameters: [{ type: 'coupon_code', coupon_code: whatsappParam(code).slice(0, 15) }],
        });
      }
    });
    const preview = [
      c.header?.format === 'TEXT' ? fill(c.header.text, values, format) : null,
      fill(c.body, values, format),
      c.footer || null,
    ]
      .filter(Boolean)
      .join('\n\n');
    return {
      payload: { kind: 'template', name: template.key, language: template.language, components },
      preview,
    };
  }

  if (template.channel === 'telegram') {
    // Telegram counts 4096 characters after entity parsing
    // (https://core.telegram.org/bots/api#sendmessage). Cutting HTML could
    // break a tag or entity, so an over-long result is refused instead.
    const text = fill(c.text, values, format, escapeHtml);
    const poll = Boolean(c.poll) && !options.pollAsButtons;
    if (telegramVisibleLength(text) > (poll ? TELEGRAM_CAPTION : 4096)) throw variableError('text', 'too_long');
    const buttons = (c.buttons || []).map((b) => telegramButton(b, values, format));
    const preview = fill(c.text, values, format);
    if (!c.poll) {
      const payload = { text };
      if (buttons.length) payload.buttons = buttons;
      return { payload, preview };
    }
    const question = safeSlice(fill(c.poll.question, values, format), 300);
    if (poll)
      return {
        payload: {
          kind: 'poll',
          text,
          question,
          options: c.answers.options.map((o) => o.title),
          multiple: c.poll.multiple === true,
          ...(buttons.length ? { buttons } : {}),
        },
        preview: [preview, question].filter(Boolean).join('\n\n'),
      };
    const answers = c.answers.options.map((o) => ({ title: o.title, payload: o.payload }));
    return {
      payload: { text: [text, escapeHtml(question)].filter(Boolean).join('\n\n'), buttons: [...answers, ...buttons] },
      preview: [preview, question].filter(Boolean).join('\n\n'),
    };
  }

  if (template.channel === 'rcs') {
    const text = safeSlice(fill(c.text, values, format), 1600);
    const title = c.title ? fill(c.title, values, format).slice(0, 200) : null;
    if (c.contentSid) {
      // Twilio Content templates use numbered variables ({{1}}, {{2}} …) in
      // the order stored when the template was created (content.variableOrder).
      const order = Array.isArray(c.variableOrder) ? c.variableOrder : templateVariables(template);
      const contentVariables = Object.fromEntries(order.map((name, i) => [String(i + 1), values[name] ?? '']));
      return {
        payload: { kind: 'rcs', contentSid: c.contentSid, contentVariables, text },
        preview: [title, text].filter(Boolean).join('\n\n'),
      };
    }
    const body = title ? safeSlice(`${title}\n\n${text}`, 1600) : text;
    return {
      payload: { kind: 'rcs', text: body, ...(c.mediaUrl ? { mediaUrl: c.mediaUrl } : {}) },
      preview: body,
    };
  }

  const tail = c.answers ? numberedAnswers(c.answers) : '';
  const own = safeSlice(fill(c.text, values, format), tail ? 1600 - tail.length - 2 : 1600);
  const text = [own, tail].filter(Boolean).join('\n\n');
  return { payload: { text }, preview: text, ...(tail ? { tail } : {}), sms: smsSegments(text) };
}

/**
 * @param {string} field
 * @param {string} reason
 * @returns {Error & {code: string, details: object}}
 */
const variableError = (field, reason) =>
  Object.assign(new Error('INVALID_VARIABLE'), { code: 'INVALID_VARIABLE', details: { field, reason } });

/**
 * Button of a Telegram template with its variables filled. The Bot API
 * refuses the whole message for one bad address, so it is checked here.
 *
 * @param {{type?: string, title: string, payload?: string, url?: string, value?: string}} button
 * @param {Record<string,string>} values
 * @param {'named'|'positional'} format
 * @returns {{title: string, payload?: string, url?: string, copy?: string}}
 */
function telegramButton(button, values, format) {
  if (button.type === 'COPY') {
    const copy = fill(button.value, values, format);
    if (!copy || copy.length > 256) throw variableError('buttons', 'copy');
    return { title: button.title, copy };
  }
  if (button.type !== 'URL') return { title: button.title, payload: button.payload };
  let url = null;
  try {
    url = new URL(fill(button.url, values, format).trim());
  } catch {
    // reported below
  }
  if (!url || !/^https?:$/.test(url.protocol)) throw variableError('buttons', 'url');
  return { title: button.title, url: url.toString() };
}

/**
 * WhatsApp content as a message inside the 24-hour window.
 *
 * @param {object} c - Compiled WhatsApp content.
 * @param {Record<string,string>} values
 * @param {'named'|'positional'} format
 * @param {{session: string, headerMedia?: {link: string, filename?: string}|null}} options
 * @returns {{payload: object, preview: string}}
 */
function renderSession(c, values, format, { session, headerMedia }) {
  const text = fill(c.body, values, format);
  const title = c.header?.format === 'TEXT' ? fill(c.header.text, values, format) : null;
  const preview = [title, text, c.footer].filter(Boolean).join('\n\n');
  if (session === 'text') return { payload: { kind: 'text', text: safeSlice(text, 4096) }, preview };
  const replies = (c.buttons || []).filter((b) => b.type === 'QUICK_REPLY');
  const described = new Map((c.answers?.options || []).map((o) => [o.payload, o.description]));
  const payload = { kind: session, text: safeSlice(text, 1024) };
  if (title) payload.header = { text: safeSlice(title, 60) };
  else if (headerMedia) payload.header = { mediaType: c.header.format.toLowerCase(), ...headerMedia };
  if (c.footer) payload.footer = c.footer;
  if (session === 'cta') {
    const [link] = c.buttons;
    payload.link = { title: link.text, url: fill(link.url, values, format) };
  } else
    payload.buttons = replies.map((b) => ({
      id: b.payload,
      title: b.text,
      ...(session === 'list' && described.get(b.payload) ? { description: described.get(b.payload) } : {}),
    }));
  if (session === 'list') payload.label = c.answers.label;
  return { payload, preview };
}

module.exports = {
  telegramVisibleLength,
  truncateTelegramText,
  safeSlice,
  placeholders,
  templateVariables,
  variablesSchema,
  render,
  valuesOf,
  whatsappParam,
  fillRaw,
  smsSegments,
  escapeHtml,
  clean,
};
