'use strict';

/**
 * The sent text kept for the message log. It lives in its own sealed column
 * (`mg_messages.content_sealed`), separate from the send payload, so it
 * survives delivery and goes away with the message retention period or the
 * erasure of the contact.
 *
 * One-time codes are never kept, whatever the settings say.
 */
const { seal, tryOpen } = require('../utils/crypto');

const CONTENT = 'message-content';

/** Names that stand for a one-time code or a password. */
const SECRET_NAME =
  /(^|_)(otp|2fa|mfa|pin|tan|passcode|password)(_|$)|(verification|verify|login|signin|auth|security|access|confirmation|one_?time)_?code/i;

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };

/**
 * Readable text of a rendered Telegram HTML message. Values were escaped
 * when the template was rendered, so removing tags never removes user input.
 *
 * @param {string} html
 * @returns {string}
 */
const telegramText = (html) =>
  String(html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity]);

/**
 * Whether a message may carry a one-time code: an authentication template,
 * a template key such as `login_code`, or a variable such as `otp`. A
 * variable named just `code` counts too; a voucher should be called
 * `voucher_code` to show up in the log.
 *
 * @param {object|null} template - Template DTO, or null for free text.
 * @returns {boolean}
 */
function isSensitive(template) {
  if (!template) return false;
  if (template.category === 'AUTHENTICATION' || template.content?.otp) return true;
  if (SECRET_NAME.test(String(template.key || ''))) return true;
  return (template.variables || []).some(({ name }) => name === 'code' || SECRET_NAME.test(String(name)));
}

/**
 * @param {{text?: string|null, buttons?: string[], attachment?: object|null}} content
 * @param {string} encryptionKey
 * @returns {string|null} Sealed content, or null when there is nothing to keep.
 */
function sealContent(content, encryptionKey) {
  const value = {};
  if (content?.text) value.text = String(content.text).slice(0, 5000);
  if (content?.buttons?.length) value.buttons = content.buttons.map((b) => String(b).slice(0, 60)).slice(0, 10);
  if (content?.attachment) value.attachment = content.attachment;
  return Object.keys(value).length ? seal(value, CONTENT, encryptionKey) : null;
}

/**
 * @param {object} row - Message row.
 * @param {string} encryptionKey
 * @returns {{text: string|null, buttons: string[], attachment: object|null}}
 */
function openContent(row, encryptionKey) {
  const value = (row?.content_sealed && tryOpen(row.content_sealed, CONTENT, encryptionKey)) || {};
  return { text: value.text ?? null, buttons: value.buttons || [], attachment: value.attachment || null };
}

module.exports = { isSensitive, openContent, sealContent, telegramText };
