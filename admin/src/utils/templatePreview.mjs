/**
 * Client-side template preview. Mirrors server/src/utils/template-engine.js
 * (placeholder syntax and SMS segment rules) so the editor can preview
 * unsaved changes. The server render stays authoritative on send.
 */

import { numberedAnswers, telegramHtml } from '../../../server/src/shared/compose.mjs';

const NAMED = /\{\{\s*([a-z][a-z0-9_]{0,59})\s*\}\}/g;
const POSITIONAL = /\{\{\s*([1-9][0-9]?)\s*\}\}/g;
const GSM7 =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXT = '^{}\\[~]|€';

/**
 * Placeholders in a text, in order of first appearance.
 *
 * @param {string} text - Template text.
 * @param {'named' | 'positional'} [format] - Placeholder style.
 * @returns {string[]} Names.
 */
export function placeholders(text, format = 'named') {
  const re = format === 'positional' ? POSITIONAL : NAMED;
  const found = [];
  for (const match of String(text || '').matchAll(re)) if (!found.includes(match[1])) found.push(match[1]);
  return found;
}

/**
 * Every placeholder of a template's content (header text, body, RCS title,
 * text, URL buttons), in the server's order (template-engine.js).
 *
 * @param {{channel: string, parameterFormat?: string, content: object}} template - Template.
 * @returns {string[]} Names.
 */
export function templateVariables(template) {
  const format = template.parameterFormat === 'positional' ? 'positional' : 'named';
  const c = template.content || {};
  const texts = [c.header?.format === 'TEXT' ? c.header.text : '', c.body, c.title, c.text, c.poll?.question];
  for (const button of c.buttons || []) {
    if (button.type === 'URL') texts.push(button.url);
    if (button.type === 'COPY') texts.push(button.value);
  }
  const names = [];
  for (const text of texts) for (const name of placeholders(text, format)) if (!names.includes(name)) names.push(name);
  return names;
}

/**
 * Splits a text into plain and placeholder parts for highlighted rendering.
 * A placeholder is replaced by its value, else its example, else kept as `{{name}}`.
 *
 * @param {string} text - Template text.
 * @param {Record<string, string>} values - Variable values.
 * @param {Record<string, string>} examples - Example values.
 * @param {'named' | 'positional'} [format] - Placeholder style.
 * @returns {Array<{text: string, variable?: string, filled?: boolean}>} Parts.
 */
export function previewParts(text, values = {}, examples = {}, format = 'named') {
  const re = format === 'positional' ? POSITIONAL : NAMED;
  const parts = [];
  let last = 0;
  const source = String(text || '');
  for (const match of source.matchAll(re)) {
    if (match.index > last) parts.push({ text: source.slice(last, match.index) });
    const name = match[1];
    const value = values[name] || examples[name];
    parts.push({ text: value ? String(value) : `{{${name}}}`, variable: name, filled: Boolean(value) });
    last = match.index + match[0].length;
  }
  if (last < source.length) parts.push({ text: source.slice(last) });
  return parts;
}

/** Telegram tags and the style they stand for. */
const STYLE_OF_TAG = {
  b: 'bold',
  strong: 'bold',
  i: 'italic',
  em: 'italic',
  s: 'struck',
  strike: 'struck',
  del: 'struck',
  code: 'code',
  pre: 'code',
};
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"' };

/**
 * Splits a text into passages with their formatting, as the channel shows
 * it: `*bold*` on WhatsApp, HTML tags on Telegram, none on RCS and SMS.
 *
 * @param {string} text - Template text; placeholders are kept.
 * @param {string} channel - Channel.
 * @returns {Array<{text: string, bold?: true, italic?: true, struck?: true, code?: true}>} Passages.
 */
export function richParts(text, channel) {
  const source = String(text || '');
  if (channel !== 'whatsapp' && channel !== 'telegram') return source ? [{ text: source }] : [];
  const html = channel === 'whatsapp' ? telegramHtml(source) : source;
  const parts = [];
  const open = new Map();
  const push = (raw) => {
    if (!raw) return;
    const styles = [...open].filter(([, depth]) => depth > 0).map(([style]) => [style, true]);
    parts.push({
      text: raw.replace(/&(lt|gt|amp|quot);/g, (_, name) => ENTITIES[name]),
      ...Object.fromEntries(styles),
    });
  };
  let last = 0;
  for (const match of html.matchAll(/<(\/?)([a-z][a-z0-9-]*)(?:\s[^<>]*)?>/gi)) {
    push(html.slice(last, match.index));
    const style = STYLE_OF_TAG[match[2].toLowerCase()];
    if (style) open.set(style, (open.get(style) || 0) + (match[1] ? -1 : 1));
    last = match.index + match[0].length;
  }
  push(html.slice(last));
  return parts;
}

/**
 * Main text of a template without its formatting, for lists and short
 * previews.
 *
 * @param {{channel: string, content?: object}} template - Template.
 * @returns {string} Text (unrendered placeholders kept).
 */
export const contentText = ({ channel, content = {} }) =>
  richParts(content.body ?? (content.text || content.poll?.question), channel)
    .map((part) => part.text)
    .join('');

/**
 * Whole text of an SMS: the numbered answers follow the text, as the server
 * renders it.
 *
 * @param {{text?: string, answers?: object}} content - SMS content.
 * @returns {string} Text (unrendered placeholders kept).
 */
export const smsText = (content) =>
  [content?.text, content?.answers ? numberedAnswers(content.answers) : ''].filter(Boolean).join('\n\n');

/**
 * Plain rendered text.
 *
 * @param {string} text - Template text.
 * @param {Record<string, string>} values - Values.
 * @param {Record<string, string>} examples - Examples.
 * @param {'named' | 'positional'} [format] - Placeholder style.
 * @returns {string} Text.
 */
export function renderText(text, values, examples, format) {
  return previewParts(text, values, examples, format)
    .map((p) => p.text)
    .join('');
}

/**
 * Text Twilio shows on devices without RCS (the `twilio/text` fallback of an
 * RCS template): title, blank line, text. Mirrors submitToTwilio and render
 * in the server.
 *
 * @param {{title?: string, text?: string}} content - RCS content.
 * @returns {string} Fallback text (unrendered placeholders kept).
 */
export function rcsFallbackText(content) {
  const c = content || {};
  return [c.title, c.text, c.answers ? numberedAnswers(c.answers) : ''].filter(Boolean).join('\n\n');
}

/**
 * SMS length: GSM-7 (160/153 per segment) or UCS-2 (70/67).
 *
 * @param {string} text - Rendered text.
 * @returns {{encoding: 'GSM-7' | 'UCS-2', characters: number, segments: number}} Info.
 */
export function smsSegments(text) {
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
 * Template key from a display name: lowercase, digits and underscores.
 *
 * @param {string} name - Display name.
 * @returns {string} Key (may be empty).
 */
export function keyFromName(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/, '')
    .slice(0, 120);
}
