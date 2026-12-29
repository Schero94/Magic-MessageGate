/**
 * Plain sentence for what a channel shows differently. The codes come from
 * `compile` in server/src/shared/compose.mjs.
 *
 * @param {(id: string, def: string, values?: object) => string} t - Translator.
 * @param {{ code: string, count?: number }} note - Note.
 * @returns {string | null} Sentence.
 */
export function noteText(t, { code, count }) {
  switch (code) {
    case 'pollAsButtons':
      return t('compose.note.pollAsButtons', 'There are no polls here: the answers are buttons.');
    case 'listAsButtons':
      return t('compose.note.listAsButtons', 'There is no list here: the choices are buttons.');
    case 'listInWindow':
      return t(
        'compose.note.listInWindow',
        'Shown as a list when the contact wrote within the last 24 hours. Otherwise the template is sent, which has buttons only.'
      );
    case 'oneAnswerPerTap':
      return t('compose.note.oneAnswerPerTap', 'Every tap is an answer of its own; several cannot be sent together.');
    case 'copyLabelFixed':
      return t('compose.note.copyLabelFixed', 'WhatsApp decides what the copy button is called.');
    case 'seeAllOptions':
      return t('compose.note.seeAllOptions', 'With more than three buttons, the others open with "See all options".');
    case 'notOnDesktop':
      return t(
        'compose.note.notOnDesktop',
        'WhatsApp on a computer does not show this combination of buttons, only the app on the phone does.'
      );
    case 'actionsInText':
      return t(
        'compose.note.actionsInText',
        '{count, plural, one {# button is written in the text, with its address or number.} other {# buttons are written in the text, with their addresses or numbers.}}',
        { count }
      );
    case 'phoneInText':
      return t(
        'compose.note.phoneInText',
        'There is no call button here. The number is in the text, where it can be tapped.'
      );
    case 'formattingRemoved':
      return t('compose.note.formattingRemoved', 'Bold and italic are sent as plain text.');
    case 'answersNumbered':
      return t(
        'compose.note.answersNumbered',
        'The answers are numbered. A reply with the number arrives like a tap on the button.'
      );
    case 'replyNeedsNumber':
      return t(
        'compose.note.replyNeedsNumber',
        'Replies only arrive when the SMS account sends from a phone number, not from a name.'
      );
    case 'mediaAsLink':
      return t('compose.note.mediaAsLink', 'The file is sent as a link, which makes the SMS longer.');
    default:
      return null;
  }
}

/**
 * Plain sentence for an error code of the builder.
 *
 * @param {(id: string, def: string, values?: object) => string} t - Translator.
 * @returns {Record<string, string>} Messages by code.
 */
export const composeErrors = (t) => ({
  required: t('form.required', 'This field is required.'),
  invalid: t('editor.error.invalid', 'This value does not have the expected format.'),
  tooLong: t('editor.error.tooLong', 'This text is too long.'),
  url: t('editor.error.https', 'Use a full https:// address.'),
  phone: t('editor.error.phone', 'Use the international format with + and country code.'),
  payload: t('editor.error.payload', 'Use 1 to 64 letters, digits or the characters _ . : -'),
  duplicate: t('compose.error.duplicate', 'This value is already used by another answer.'),
  variable: t('compose.error.variable', 'Variables are not possible here.'),
  tooFew: t('compose.error.tooFew', 'Add another answer: a question needs two, buttons and lists need one.'),
  exists: t('compose.error.exists', 'A template for all channels already has this key and language.'),
  example: t('editor.error.example', 'Meta needs an example for every variable.'),
});
