/**
 * Form model of the builder for templates on all channels: one message that
 * the server compiles into a normal template per channel. The rules live in
 * server/src/shared/compose.mjs, which the server uses as well, so the
 * preview shows what is stored and sent.
 */
import { CHANNEL_ORDER, compile, payloadFrom, validateMessage } from '../../../server/src/shared/compose.mjs';
import { starterDraft } from './starters.mjs';
import { placeholders } from './templatePreview.mjs';
import { KEY_PATTERN, LANGUAGE_PATTERN, syncVariables } from './templates.mjs';

export {
  ANSWER_KINDS,
  CHANNEL_ORDER,
  COMPOSE_LIMITS,
  defaultListLabel,
  defaultPrompt,
} from '../../../server/src/shared/compose.mjs';

/** Name of a variable, as the server accepts it. */
const VARIABLE_NAME = /^[a-z][a-z0-9_]{0,59}$/;

/** Field of an action that holds its target. */
export const ACTION_FIELD = { link: 'url', phone: 'phone', copy: 'value' };

const has = (value) => String(value ?? '').trim().length > 0;

/**
 * @param {string} [language] - Language of the text.
 * @returns {object} New draft for all channels.
 */
export const emptyComposition = (language = 'en') => ({
  key: '',
  name: '',
  language,
  category: 'UTILITY',
  channels: [...CHANNEL_ORDER],
  message: { text: '' },
  variables: [],
  isActive: true,
});

/**
 * Applies `change` to every text of a message that may contain variables.
 *
 * @param {object} message - Message.
 * @param {(text: string) => string} change - Returns the new text.
 * @returns {object} Copy.
 */
function mapTexts(message, change) {
  const text = (value) => (typeof value === 'string' ? change(value) : value);
  const out = { ...message };
  if (out.title !== undefined) out.title = text(out.title);
  out.text = text(out.text);
  if (out.texts) out.texts = Object.fromEntries(Object.entries(out.texts).map(([c, value]) => [c, text(value)]));
  if (out.answers?.question !== undefined) out.answers = { ...out.answers, question: text(out.answers.question) };
  if (out.actions) out.actions = out.actions.map((a) => ({ ...a, url: text(a.url), value: text(a.value) }));
  return out;
}

/**
 * Definitions of all variables in the message, in order of appearance.
 * Label, example and limits of known ones are kept.
 *
 * @param {object} draft - Draft.
 * @returns {Array<{name: string, label?: string, example?: string, required: boolean, maxLength: number}>} Variables.
 */
export function compositionVariables(draft) {
  const names = [];
  mapTexts(draft.message, (text) => {
    for (const name of placeholders(text)) if (!names.includes(name)) names.push(name);
    return text;
  });
  const known = new Map((draft.variables || []).map((v) => [v.name, v]));
  return names.map((name) => ({ required: true, maxLength: 256, ...(known.get(name) || {}), name }));
}

/**
 * Renames a variable in the whole message.
 *
 * @param {object} draft - Draft.
 * @param {string} from - Current name.
 * @param {string} to - New name.
 * @returns {{ draft: object, error: null | 'invalid' | 'duplicate' }} Result; the draft is unchanged on an error.
 */
export function renameCompositionVariable(draft, from, to) {
  if (from === to) return { draft, error: null };
  if (!VARIABLE_NAME.test(to)) return { draft, error: 'invalid' };
  const variables = compositionVariables(draft);
  if (variables.some((v) => v.name === to)) return { draft, error: 'duplicate' };
  const pattern = new RegExp(`\\{\\{\\s*${from}\\s*\\}\\}`, 'g');
  return {
    draft: {
      ...draft,
      message: mapTexts(draft.message, (text) => text.replace(pattern, `{{${to}}}`)),
      variables: variables.map((v) => (v.name === from ? { ...v, name: to } : v)),
    },
    error: null,
  };
}

/**
 * Next free variable name for "Insert variable".
 *
 * @param {object} draft - Draft.
 * @returns {string} `variable_1` or the next number.
 */
export function nextCompositionVariable(draft) {
  const names = compositionVariables(draft).map((v) => v.name);
  let n = 1;
  while (names.includes(`variable_${n}`)) n += 1;
  return `variable_${n}`;
}

/**
 * Adds an empty answer. `auto` marks a code value that still follows the
 * title; it only exists in the form.
 *
 * @param {object} answers - Answers of the message.
 * @returns {object} Answers.
 */
export const addOption = (answers) => ({
  ...answers,
  options: [...answers.options, { title: '', payload: '', auto: true }],
});

/**
 * Changes an answer. The code value follows the title until it is edited or
 * the template is saved, because code relies on it from then on.
 *
 * @param {object} answers - Answers of the message.
 * @param {number} index - Answer.
 * @param {{title?: string, payload?: string, description?: string}} patch - Changes.
 * @returns {object} Answers.
 */
export function updateOption(answers, index, patch) {
  const others = answers.options.filter((_, i) => i !== index).map((o) => o.payload);
  return {
    ...answers,
    options: answers.options.map((option, i) => {
      if (i !== index) return option;
      const next = { ...option, ...patch };
      if (patch.payload !== undefined) delete next.auto;
      else if (next.auto && patch.title !== undefined)
        next.payload = has(patch.title) ? payloadFrom(patch.title, others) : '';
      return next;
    }),
  };
}

/**
 * Message as the server stores it: only what is filled in, and per action
 * only the field of its type.
 *
 * @param {object} message - Message of the draft.
 * @param {string[]} channels - Selected channels.
 * @returns {object} Message.
 */
function cleanMessage(message, channels) {
  const out = { text: String(message.text ?? '').trim() };
  for (const field of ['title', 'footer']) if (has(message[field])) out[field] = message[field].trim();
  const texts = Object.entries(message.texts || {}).filter(
    ([channel, text]) => channels.includes(channel) && has(text)
  );
  if (texts.length) out.texts = Object.fromEntries(texts.map(([channel, text]) => [channel, text.trim()]));
  if (message.media?.fileId) out.media = { fileId: message.media.fileId, format: message.media.format };
  if (message.answers) {
    const { kind, question, multiple, label, prompt, options } = message.answers;
    out.answers = {
      kind,
      ...(kind === 'poll' && has(question) ? { question: question.trim() } : {}),
      ...(kind === 'poll' && multiple ? { multiple: true } : {}),
      ...(kind === 'list' && has(label) ? { label: label.trim() } : {}),
      ...(has(prompt) ? { prompt: prompt.trim() } : {}),
      options: options.map((o) => ({
        title: String(o.title ?? '').trim(),
        payload: String(o.payload ?? '').trim(),
        ...(has(o.description) ? { description: o.description.trim() } : {}),
      })),
    };
  }
  if (message.actions?.length)
    out.actions = message.actions.map((a) => ({
      type: a.type,
      title: String(a.title ?? '').trim(),
      [ACTION_FIELD[a.type]]: String(a[ACTION_FIELD[a.type]] ?? '').trim(),
    }));
  return out;
}

/** Stand-ins for targets that are not filled in yet, so the preview already shows a button. */
const PENDING = { link: 'https://…', phone: '+…', copy: '…' };

/**
 * What one channel shows: the compiled content in the shape of a template of
 * this channel, and what is different there.
 *
 * @param {object} draft - Draft, may be incomplete.
 * @param {'rcs' | 'whatsapp' | 'telegram' | 'sms'} channel - Channel.
 * @returns {{ template: object, notes: Array<{code: string, count?: number}>, tooLong: null | {max: number, length: number} }} Template for `TemplatePreview`, notes, and the limit when the text does not fit.
 */
export function previewFor(draft, channel) {
  const message = cleanMessage(draft.message, draft.channels);
  if (message.answers && !message.answers.options.length) delete message.answers;
  if (message.actions)
    message.actions = message.actions.map((a) => {
      const field = ACTION_FIELD[a.type];
      return a[field] ? a : { ...a, [field]: PENDING[a.type] };
    });
  const { content, notes, tooLong } = compile(message, channel, { language: draft.language });
  return {
    template: {
      channel,
      language: draft.language,
      parameterFormat: 'named',
      content,
      variables: compositionVariables(draft),
    },
    notes,
    tooLong,
  };
}

/**
 * Checks a draft before it is saved.
 *
 * @param {object} draft - Draft.
 * @returns {Record<string, string>} Error codes by path: `name`, `key`, `language`, `channels`, `message.…`, and `channel.<name>` when the finished text is too long for one channel.
 */
export function validateComposition(draft) {
  const errors = {};
  if (!has(draft.name)) errors.name = 'required';
  if (!draft.key) errors.key = 'required';
  else if (!KEY_PATTERN.test(draft.key)) errors.key = 'invalid';
  if (!LANGUAGE_PATTERN.test(String(draft.language || ''))) errors.language = 'invalid';
  if (!draft.channels.length) errors.channels = 'required';
  const message = cleanMessage(draft.message, draft.channels);
  for (const [path, code] of Object.entries(validateMessage(message))) errors[`message.${path}`] = code;
  // A field that is too long on its own is already reported there.
  if (!Object.keys(errors).some((path) => path.startsWith('message.')))
    for (const channel of draft.channels)
      if (compile(message, channel, { language: draft.language }).tooLong) errors[`channel.${channel}`] = 'tooLong';
  return errors;
}

/**
 * Request body. Key and language stay as they are after creation; `version`
 * lets the server notice that somebody else saved meanwhile.
 *
 * @param {object} draft - Draft.
 * @param {boolean} isNew - Create or update.
 * @param {string[]} [replace] - Channels whose independent template is overwritten.
 * @returns {object} Body.
 */
export function compositionPayload(draft, isNew, replace = []) {
  const body = {
    name: draft.name.trim(),
    category: draft.category,
    channels: draft.channels,
    message: cleanMessage(draft.message, draft.channels),
    variables: compositionVariables(draft).map((v) => ({
      name: v.name,
      required: v.required !== false,
      maxLength: Number(v.maxLength) || 256,
      ...(has(v.label) ? { label: v.label.trim() } : {}),
      ...(has(v.example) ? { example: v.example } : {}),
    })),
    isActive: draft.isActive,
    ...(replace.length ? { replace } : {}),
  };
  return isNew ? { ...body, key: draft.key, language: draft.language } : { ...body, version: draft.version };
}

/** Telegram's HTML back to the marks the builder uses. */
const MARK_OF_TAG = { b: '*', strong: '*', i: '_', em: '_', s: '~', strike: '~', del: '~', code: '`' };

/**
 * @param {string} html - Text of a Telegram template.
 * @returns {string} The same text with `*bold*`, `_italic_`, `~struck~` and `` `code` ``.
 */
const fromTelegramHtml = (html) =>
  String(html || '')
    .replace(/<\/?([a-z]+)[^>]*>/gi, (_, tag) => MARK_OF_TAG[tag.toLowerCase()] || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

/**
 * Draft for all channels from a template of one channel. Key and language
 * stay, so code that already sends this key reaches the other channels too.
 *
 * @param {object} template - Template DTO of one channel.
 * @returns {object} Draft.
 */
export function fromTemplate(template) {
  const positional = template.parameterFormat === 'positional';
  // Texts for all channels use names; `{{1}}` becomes `{{value_1}}`.
  const named = (text) =>
    positional ? String(text ?? '').replace(/\{\{\s*([1-9][0-9]?)\s*\}\}/g, '{{value_$1}}') : String(text ?? '');
  const nameOf = (name) => (positional && /^\d+$/.test(name) ? `value_${name}` : name);
  const c = template.content || {};
  const message = {};
  const title = c.header?.format === 'TEXT' ? c.header.text : c.title;
  if (has(title)) message.title = named(title);
  message.text = named(template.channel === 'telegram' ? fromTelegramHtml(c.text) : (c.body ?? c.text));
  if (has(c.footer)) message.footer = c.footer;
  if (c.header?.fileId) message.media = { fileId: c.header.fileId, format: c.header.format };

  const options = [];
  const actions = [];
  for (const b of c.buttons || []) {
    const label = b.text ?? b.title ?? '';
    if (b.type === 'URL') actions.push({ type: 'link', title: label, url: named(b.url) });
    else if (b.type === 'PHONE_NUMBER') actions.push({ type: 'phone', title: label, phone: b.phone });
    else if (b.type === 'COPY_CODE')
      actions.push({ type: 'copy', title: label, value: b.variable ? `{{${nameOf(b.variable)}}}` : '' });
    else
      options.push({
        title: label,
        payload:
          b.payload ||
          payloadFrom(
            label,
            options.map((o) => o.payload)
          ),
      });
  }
  if (options.length) message.answers = { kind: 'buttons', options };
  if (actions.length) message.actions = actions;
  const draft = {
    ...emptyComposition(template.language),
    key: template.key,
    name: template.name,
    category: template.category === 'MARKETING' ? 'MARKETING' : 'UTILITY',
    message,
    variables: syncVariables(template).map((v) => ({ ...v, name: nameOf(v.name) })),
  };
  return { ...draft, variables: compositionVariables(draft) };
}

/**
 * Draft from a starter text.
 *
 * @param {string} key - Starter key.
 * @param {{ name: string, language: string }} options - Name and language of the text.
 * @returns {object} Draft.
 */
export const starterComposition = (key, options) =>
  fromTemplate(starterDraft(key, { ...options, channel: 'whatsapp' }));

/**
 * New draft with the content of an existing one.
 *
 * @param {object} source - Saved template for all channels.
 * @param {{ name: string }} options - Name of the copy.
 * @returns {object} Draft.
 */
export function copyComposition(source, { name }) {
  const { language, category, channels, message, variables } = structuredClone(source);
  return {
    ...emptyComposition(language),
    key: `${source.key.slice(0, 115)}_copy`,
    name,
    category,
    channels,
    message,
    variables,
  };
}

/**
 * Rows of the template list: templates that belong to one message for all
 * channels share a row, in the place of the first one.
 *
 * @param {object[]} templates - Template DTOs.
 * @returns {object[]} Rows: the first template plus `templates` (in channel order) and the usage of all.
 */
export function groupTemplates(templates) {
  const rows = new Map();
  for (const tpl of templates) {
    const id = tpl.compositionId ? `all:${tpl.compositionId}` : tpl.id;
    const row = rows.get(id);
    if (row) row.templates.push(tpl);
    else rows.set(id, { ...tpl, templates: [tpl] });
  }
  return [...rows.values()].map((row) => {
    const list = row.templates.sort((a, b) => CHANNEL_ORDER.indexOf(a.channel) - CHANNEL_ORDER.indexOf(b.channel));
    const sum = (field) => list.reduce((total, tpl) => total + (tpl.usage?.[field] || 0), 0);
    return { ...row, templates: list, usage: { sent: sum('sent'), replied: sum('replied') } };
  });
}
