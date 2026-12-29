/**
 * Cross-channel messages: one message, written once, compiled into the
 * content of the normal WhatsApp, RCS, Telegram and SMS template.
 *
 * This module is pure and shared: the server compiles on save, the builder in
 * the admin compiles on every key press for its preview, so both always show
 * and store the same result. Every channel uses its native form; what a
 * channel cannot do has a defined replacement, reported as a note.
 *
 * Provider limits (read 2026-12-29):
 * - WhatsApp templates: 10 buttons, of these 2 links, 1 phone number and 1
 *   copy code (its label is preset); quick replies stand together; no list and
 *   no poll. Four or more buttons, or replies mixed with other buttons, are
 *   not shown on WhatsApp desktop.
 *   https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components
 * - RCS through Twilio (`twilio/card`): 11 buttons, reply/link/phone; no copy
 *   button, no list and no poll. https://www.twilio.com/docs/content/twiliocard
 * - Telegram (Bot API 10.5): inline keyboard with callback, link and copy
 *   buttons, links are http(s) only (no `tel:`); polls with 1-12 options, a
 *   question up to 300 and a description up to 1024 characters.
 *   https://core.telegram.org/bots/api#sendpoll
 * - SMS: text only.
 */

/** Order in which channels are tried and shown: SMS is always last. */
export const CHANNEL_ORDER = Object.freeze(['rcs', 'whatsapp', 'telegram', 'sms']);

export const ANSWER_KINDS = Object.freeze(['buttons', 'list', 'poll']);
export const ACTION_TYPES = Object.freeze(['link', 'phone', 'copy']);

export const COMPOSE_LIMITS = Object.freeze({
  title: 60,
  text: 1024,
  footer: 60,
  question: 255,
  // Shortest limit of all channels (RCS quick reply), so one title fits everywhere.
  answerTitle: 20,
  answerDescription: 72,
  answers: 10,
  // Several payloads go into one answer (`a,b`), which has 256 characters.
  multiplePayload: 24,
  actionTitle: 20,
  actions: 5,
  copyValue: 256,
  prompt: 160,
  listLabel: 20,
});

/** Text limits of the compiled channel content. */
export const CHANNEL_TEXT = Object.freeze({ whatsapp: 1024, rcs: 1600, telegram: 4096, sms: 1600 });

const WHATSAPP_BUTTONS = 10;
const WHATSAPP_LINKS = 2;
/** The coupon code parameter has at most 15 characters. */
export const WHATSAPP_COPY = 15;
const RCS_BUTTONS = 11;
/** Limit of a photo caption and of a poll description. */
export const TELEGRAM_CAPTION = 1024;

const PLACEHOLDER = /\{\{\s*[a-z][a-z0-9_]{0,59}\s*\}\}/g;
const ONLY_PLACEHOLDER = /^\{\{\s*([a-z][a-z0-9_]{0,59})\s*\}\}$/;
/** A link WhatsApp and RCS accept as a button: fixed start, at most one variable at the end. */
const BUTTON_LINK = /^https:\/\/[^\s{}]+(?:\{\{\s*[a-z][a-z0-9_]{0,59}\s*\}\})?$/;

/** Instruction under the numbered answers of an SMS: [one answer, several answers]. */
const PROMPTS = {
  en: ['Reply with the number.', 'Reply with one or more numbers, for example 1 2.'],
  de: ['Einfach mit der Zahl antworten.', 'Einfach mit einer oder mehreren Zahlen antworten, zum Beispiel 1 2.'],
  fr: ['Répondre avec le chiffre.', 'Répondre avec un ou plusieurs chiffres, par exemple 1 2.'],
  es: ['Responder con el número.', 'Responder con uno o varios números, por ejemplo 1 2.'],
  pt: ['Responder com o número.', 'Responder com um ou mais números, por exemplo 1 2.'],
};

/** Button that opens a WhatsApp list. */
const LIST_LABELS = { en: 'Choose', de: 'Auswählen', fr: 'Choisir', es: 'Elegir', pt: 'Escolher' };

/**
 * @param {string} language
 * @returns {string} Default label of the button that opens a list.
 */
export const defaultListLabel = (language) => LIST_LABELS[String(language || '').slice(0, 2)] || LIST_LABELS.en;

/**
 * @param {string} language - Template language such as `de` or `pt_BR`.
 * @param {boolean} [multiple] - Several answers are allowed.
 * @returns {string} Default instruction for numbered answers.
 */
export function defaultPrompt(language, multiple = false) {
  const texts = PROMPTS[String(language || '').slice(0, 2)] || PROMPTS.en;
  return texts[multiple ? 1 : 0];
}

const escapeHtml = (value) =>
  String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** WhatsApp markup and its Telegram tag. `*bold*`, `_italic_`, `~struck~`, `` `code` ``. */
const MARKS = [
  ['*', 'b'],
  ['_', 'i'],
  ['~', 's'],
  ['`', 'code'],
];

/**
 * Applies `wrap` to formatted passages. Like WhatsApp, a mark only counts at
 * the edge of a word, so `snake_case` and `2 * 3 * 4` stay as they are.
 * Placeholders are hidden first, because their names contain underscores.
 *
 * @param {string} text
 * @param {(inner: string, tag: string) => string} wrap
 * @returns {string}
 */
function mapMarks(text, wrap) {
  const held = [];
  let out = String(text ?? '').replace(PLACEHOLDER, (match) => `\uE000${held.push(match) - 1}\uE001`);
  for (const [mark, tag] of MARKS) {
    const m = `\\${mark}`;
    const pattern = new RegExp(
      `(^|[\\s(>"'])${m}([^\\s${m}](?:[^${m}\\n]*[^\\s${m}])?)${m}(?=$|[\\s).,!?:;"'<])`,
      'gm'
    );
    out = out.replace(pattern, (_, before, inner) => `${before}${wrap(inner, tag)}`);
  }
  return out.replace(/\uE000(\d+)\uE001/g, (_, index) => held[Number(index)]);
}

/**
 * @param {string} text - Text with WhatsApp markup.
 * @returns {string} Text without the marks (RCS, SMS, WhatsApp header).
 */
export const plainText = (text) => mapMarks(text, (inner) => inner);

/**
 * @param {string} text - Text with WhatsApp markup.
 * @returns {string} HTML for Telegram's parse mode; everything else is escaped.
 */
export const telegramHtml = (text) => mapMarks(escapeHtml(text), (inner, tag) => `<${tag}>${inner}</${tag}>`);

/**
 * Payload for an answer title: lowercase ASCII, unique among `taken`.
 *
 * @param {string} title
 * @param {string[]} [taken]
 * @returns {string}
 */
export function payloadFrom(title, taken = []) {
  const base =
    String(title || '')
      .replace(/ß/g, 'ss')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 20) || 'answer';
  let value = base;
  for (let n = 2; taken.includes(value); n += 1) value = `${base}_${n}`;
  return value;
}

/**
 * Text of numbered answers, the replacement for buttons in an SMS. The number
 * is what an incoming "1" is mapped back with (core/answers.js).
 *
 * @param {{options: Array<{title: string, description?: string}>, prompt?: string}} answers
 * @returns {string}
 */
export function numberedAnswers(answers) {
  const lines = answers.options.map(
    (option, i) => `${i + 1} ${option.title}${option.description ? ` (${option.description})` : ''}`
  );
  return [...lines, answers.prompt].filter(Boolean).join('\n');
}

const has = (value) => String(value ?? '').trim().length > 0;

/**
 * Line for an action that cannot be a button.
 *
 * @param {{type: string, title: string, url?: string, phone?: string, value?: string}} action
 * @returns {string}
 */
const actionLine = (action) => `${action.title}: ${action.url || action.phone || action.value}`;

/**
 * Compiles a cross-channel message for one channel.
 *
 * @param {object} source - `{ title?, text?, texts?, footer?, media?, answers?, actions? }`, see core/compositions.js.
 *   `texts` holds an own text for single channels, for example a shorter one for SMS.
 * @param {'whatsapp'|'rcs'|'telegram'|'sms'} channel
 * @param {{language?: string}} [options]
 * @returns {{content: object, notes: Array<{code: string, count?: number}>, tooLong: null|{max: number, length: number}}}
 *   `content` has the shape of a template of this channel; `notes` say what the channel shows differently.
 */
export function compile(source, channel, { language = 'en' } = {}) {
  const message = has(source.texts?.[channel]) ? { ...source, text: source.texts[channel] } : source;
  const notes = [];
  const note = (code, count) => notes.push(count === undefined ? { code } : { code, count });
  const options = message.answers?.options || [];
  const kind = options.length ? message.answers.kind : null;
  const multiple = kind === 'poll' && Boolean(message.answers.multiple);
  const actions = message.actions || [];
  const described = options.filter((o) => has(o.description));
  const question = kind === 'poll' ? message.answers.question : '';
  const media = message.media?.fileId ? { fileId: message.media.fileId, format: message.media.format } : null;
  const answers = kind
    ? {
        kind,
        ...(multiple ? { multiple: true } : {}),
        ...(kind === 'list'
          ? { label: has(message.answers.label) ? message.answers.label : defaultListLabel(language) }
          : {}),
        prompt: has(message.answers.prompt) ? message.answers.prompt : defaultPrompt(language, multiple),
        options: options.map((o) => ({
          title: o.title,
          payload: o.payload,
          ...(has(o.description) ? { description: o.description } : {}),
        })),
      }
    : null;
  // Descriptions have no place on a button, so they are explained in the text.
  const explained = described.map((o) => `• ${o.title}: ${o.description}`).join('\n');
  const paragraphs = (...parts) => parts.filter(has).join('\n\n');
  const inText = [];

  if (channel === 'whatsapp') {
    const buttons = options.map((o) => ({ type: 'QUICK_REPLY', text: o.title, payload: o.payload }));
    let links = 0;
    let phones = 0;
    let copies = 0;
    for (const action of actions) {
      const room = buttons.length < WHATSAPP_BUTTONS;
      if (action.type === 'link' && room && links < WHATSAPP_LINKS && BUTTON_LINK.test(action.url)) {
        links += 1;
        buttons.push({ type: 'URL', text: action.title, url: action.url });
      } else if (action.type === 'phone' && room && !phones) {
        phones += 1;
        buttons.push({ type: 'PHONE_NUMBER', text: action.title, phone: action.phone });
      } else if (
        action.type === 'copy' &&
        room &&
        !copies &&
        (ONLY_PLACEHOLDER.test(action.value) || action.value.length <= WHATSAPP_COPY)
      ) {
        copies += 1;
        const variable = ONLY_PLACEHOLDER.exec(action.value)?.[1];
        buttons.push({ type: 'COPY_CODE', text: action.title, ...(variable ? { variable } : { value: action.value }) });
      } else inText.push(actionLine(action));
    }
    if (kind === 'poll') note('pollAsButtons');
    if (kind === 'list') note('listInWindow');
    if (multiple) note('oneAnswerPerTap');
    if (copies) note('copyLabelFixed');
    if (buttons.length > 3) note('seeAllOptions');
    // Mixed kinds and four or more buttons are not shown on WhatsApp desktop.
    if (buttons.length > 3 || (options.length && buttons.length > options.length)) note('notOnDesktop');
    if (inText.length) note('actionsInText', inText.length);
    const body = paragraphs(message.text, question, explained, inText.join('\n'));
    const header = media
      ? { format: media.format, fileId: media.fileId }
      : has(message.title)
        ? { format: 'TEXT', text: plainText(message.title) }
        : null;
    const full = media && has(message.title) ? paragraphs(`*${plainText(message.title)}*`, body) : body;
    return finish({
      body: full,
      ...(header ? { header } : {}),
      ...(has(message.footer) ? { footer: message.footer } : {}),
      ...(buttons.length ? { buttons } : {}),
      ...(answers ? { answers } : {}),
    });
  }

  if (channel === 'rcs') {
    const buttons = options.map((o) => ({ type: 'QUICK_REPLY', title: o.title, payload: o.payload }));
    for (const action of actions) {
      const room = buttons.length < RCS_BUTTONS;
      if (action.type === 'link' && room && BUTTON_LINK.test(action.url))
        buttons.push({ type: 'URL', title: action.title, url: action.url });
      else if (action.type === 'phone' && room)
        buttons.push({ type: 'PHONE_NUMBER', title: action.title, phone: action.phone });
      else inText.push(actionLine(action));
    }
    if (kind === 'poll') note('pollAsButtons');
    if (kind === 'list') note('listAsButtons');
    if (multiple) note('oneAnswerPerTap');
    if (inText.length) note('actionsInText', inText.length);
    if (hasMarks(message)) note('formattingRemoved');
    return finish({
      // Only the author's text is searched for markup, never an address or a code.
      text: paragraphs(plainText(message.text), plainText(question), explained, inText.join('\n'), message.footer),
      ...(has(message.title) ? { title: plainText(message.title) } : {}),
      ...(media ? { media } : {}),
      ...(buttons.length ? { buttons } : {}),
      ...(answers ? { answers } : {}),
    });
  }

  if (channel === 'telegram') {
    const poll = kind === 'poll';
    const buttons = poll ? [] : options.map((o) => ({ title: o.title, payload: o.payload }));
    for (const action of actions) {
      if (action.type === 'link') buttons.push({ type: 'URL', title: action.title, url: action.url });
      else if (action.type === 'copy') buttons.push({ type: 'COPY', title: action.title, value: action.value });
      else inText.push(actionLine(action));
    }
    if (kind === 'list') note('listAsButtons');
    if (inText.length) note('phoneInText', inText.length);
    const text = [
      has(message.title) ? `<b>${escapeHtml(plainText(message.title))}</b>` : '',
      telegramHtml(message.text),
      escapeHtml(paragraphs(explained, inText.join('\n'))),
      has(message.footer) ? `<i>${escapeHtml(message.footer)}</i>` : '',
    ];
    return finish(
      {
        text: paragraphs(...text),
        ...(media ? { media } : {}),
        ...(buttons.length ? { buttons } : {}),
        ...(answers ? { answers } : {}),
        ...(poll ? { poll: { question: plainText(question), multiple } } : {}),
      },
      poll ? TELEGRAM_CAPTION : CHANNEL_TEXT.telegram
    );
  }

  if (kind) note('answersNumbered');
  if (kind) note('replyNeedsNumber');
  if (actions.length) note('actionsInText', actions.length);
  if (media) note('mediaAsLink');
  if (hasMarks(message)) note('formattingRemoved');
  return finish({
    text: paragraphs(
      plainText(message.title),
      plainText(message.text),
      plainText(question),
      actions.map(actionLine).join('\n'),
      message.footer
    ),
    ...(media ? { media } : {}),
    ...(answers ? { answers } : {}),
  });

  /**
   * @param {object} content
   * @param {number} [max]
   * @returns {object}
   */
  function finish(content, max = CHANNEL_TEXT[channel]) {
    const text = channel === 'whatsapp' ? content.body : content.text;
    const visible = channel === 'telegram' ? visibleLength(text) : text.length;
    const length = channel === 'sms' && answers ? visible + 2 + numberedAnswers(answers).length : visible;
    return { content, notes, tooLong: length > max ? { max, length } : null };
  }
}

/**
 * @param {string} html
 * @returns {number} Characters after Telegram parsed the tags and entities.
 */
const visibleLength = (html) => [...html.replace(/<[^>]*>/g, '').replace(/&[a-z]+;/g, '_')].length;

/**
 * @param {object} message
 * @returns {boolean} The text uses markup that plain-text channels drop.
 */
const hasMarks = (message) =>
  [message.title, message.text, message.answers?.question].some((text) => has(text) && plainText(text) !== text);

/**
 * WhatsApp form of a compiled template inside the 24-hour window, where a
 * list and up to three reply buttons need no approval. Null when the window
 * has no form that carries the whole message (then the template is used).
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-list-messages
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-reply-buttons-messages
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-cta-url-messages
 *
 * @param {object} content - Compiled WhatsApp content.
 * @returns {null|'list'|'buttons'|'cta'|'text'}
 */
export function whatsappSessionForm(content) {
  const buttons = content.buttons || [];
  const replies = buttons.filter((b) => b.type === 'QUICK_REPLY').length;
  const hasMedia = Boolean(content.header && content.header.format !== 'TEXT');
  if (!buttons.length) return hasMedia || content.header || content.footer ? null : 'text';
  if (content.answers?.kind === 'list' && replies === buttons.length && !hasMedia) return 'list';
  if (replies === buttons.length && replies <= 3) return 'buttons';
  if (buttons.length === 1 && buttons[0].type === 'URL') return 'cta';
  return null;
}

/**
 * Checks a message before it is saved. The server validates again with zod;
 * this gives the builder a message per field.
 *
 * @param {object} message
 * @returns {Record<string, 'required'|'tooLong'|'url'|'phone'|'payload'|'duplicate'|'variable'|'tooFew'>} Error codes by field path.
 */
export function validateMessage(message) {
  const errors = {};
  const L = COMPOSE_LIMITS;
  const check = (path, value, max, required = true) => {
    if (required && !has(value)) errors[path] = 'required';
    else if (String(value ?? '').length > max) errors[path] = 'tooLong';
  };
  const fixed = (path, value) => {
    if (!errors[path] && /\{\{/.test(String(value ?? ''))) errors[path] = 'variable';
  };
  const answers = message.answers;
  const poll = answers?.kind === 'poll';
  check('title', message.title, L.title, false);
  check('text', message.text, L.text, !poll);
  for (const [channel, text] of Object.entries(message.texts || {})) check(`texts.${channel}`, text, L.text, false);
  check('footer', message.footer, L.footer, false);
  fixed('footer', message.footer);
  if (answers) {
    if (poll) check('answers.question', answers.question, L.question);
    check('answers.prompt', answers.prompt, L.prompt, false);
    fixed('answers.prompt', answers.prompt);
    check('answers.label', answers.label, L.listLabel, false);
    fixed('answers.label', answers.label);
    const least = poll ? 2 : 1;
    if (answers.options.length < least) errors['answers.options'] = 'tooFew';
    const titles = new Set();
    const payloads = new Set();
    answers.options.forEach((option, i) => {
      const at = `answers.options.${i}`;
      const title = String(option.title || '')
        .trim()
        .toLowerCase();
      check(`${at}.title`, option.title, L.answerTitle);
      fixed(`${at}.title`, option.title);
      if (title && titles.has(title)) errors[`${at}.title`] = 'duplicate';
      titles.add(title);
      check(`${at}.description`, option.description, L.answerDescription, false);
      fixed(`${at}.description`, option.description);
      const max = poll && answers.multiple ? L.multiplePayload : 64;
      if (!/^[A-Za-z0-9_.:-]+$/.test(String(option.payload || '')) || option.payload.length > max)
        errors[`${at}.payload`] = 'payload';
      else if (payloads.has(option.payload)) errors[`${at}.payload`] = 'duplicate';
      payloads.add(option.payload);
    });
  }
  (message.actions || []).forEach((action, i) => {
    const at = `actions.${i}`;
    check(`${at}.title`, action.title, L.actionTitle);
    fixed(`${at}.title`, action.title);
    if (action.type === 'link') {
      check(`${at}.url`, action.url, 1500);
      if (!errors[`${at}.url`] && !isLink(action.url)) errors[`${at}.url`] = 'url';
    } else if (action.type === 'phone') {
      if (!/^\+\d{6,16}$/.test(String(action.phone || ''))) errors[`${at}.phone`] = 'phone';
    } else check(`${at}.value`, action.value, L.copyValue);
  });
  return errors;
}

/**
 * @param {string} value
 * @returns {boolean} An https address, or one variable that holds the whole address.
 */
const isLink = (value) =>
  ONLY_PLACEHOLDER.test(String(value)) ||
  /^https:\/\/[^\s{}]+(?:\{\{\s*[a-z][a-z0-9_]{0,59}\s*\}\}[^\s]*)?$/.test(value);
