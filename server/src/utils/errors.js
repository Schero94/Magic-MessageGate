'use strict';

/**
 * Error contract of MessageGate.
 *
 * Services throw `MessageGateError` with a stable `code`; controllers turn it
 * into a Strapi HTTP error with the same code in `details.code`, so API
 * clients and AI agents can switch on the code instead of parsing text.
 */

/** @type {Record<string, {status: number, message: string}>} */
const CODES = Object.freeze({
  INVALID_PHONE: { status: 400, message: 'The phone number is not a valid mobile number' },
  INVALID_REQUEST: { status: 400, message: 'The request is invalid' },
  UNKNOWN_TEMPLATE: { status: 404, message: 'No active template with this key exists for the channel' },
  TEMPLATE_NOT_APPROVED: { status: 409, message: 'The template is not approved by the provider yet' },
  MISSING_VARIABLE: { status: 400, message: 'A template variable is missing' },
  INVALID_VARIABLE: { status: 400, message: 'A template variable is invalid' },
  NO_CONSENT: { status: 409, message: 'The contact has not given consent for this channel' },
  SUPPRESSED: { status: 409, message: 'The contact is suppressed for this channel' },
  WINDOW_CLOSED: { status: 409, message: 'Free text is only allowed within 24 hours of the last inbound message' },
  NO_ACCOUNT: { status: 409, message: 'No active account can send on this channel' },
  NO_ROUTE: { status: 409, message: 'No channel in the routing chain can reach this contact' },
  NOT_LINKED: { status: 409, message: 'The contact has not linked Telegram yet' },
  DEADLINE_PASSED: { status: 409, message: 'The deadline for this message has passed' },
  RATE_LIMITED: { status: 429, message: 'Too many requests, try again later' },
  NOT_FOUND: { status: 404, message: 'Not found' },
  FORBIDDEN: { status: 403, message: 'This action needs more permissions' },
  STATE_CHANGED: { status: 409, message: 'The message was changed meanwhile' },
  CONFIRMATION_REQUIRED: { status: 409, message: 'Confirm that the contact may get the message twice' },
  PAYLOAD_PURGED: { status: 409, message: 'The message content was already removed' },
  LOOKUP_DISABLED: { status: 409, message: 'Number lookup is not configured' },
  LOOKUP_BUDGET_EXCEEDED: { status: 429, message: 'The monthly lookup budget is used up' },
  PROVIDER_ERROR: { status: 502, message: 'The provider rejected the request' },
  INVALID_SIGNATURE: { status: 401, message: 'Unauthorized' },
  CONFIG_INVALID: { status: 400, message: 'The configuration is invalid' },
  EMBEDDED_SIGNUP_DISABLED: { status: 409, message: 'Meta Embedded Signup is not configured on the server' },
  NUMBER_INACTIVE: { status: 409, message: 'The number is not assigned to a subscriber (HLR check)' },
  RCS_NOT_CAPABLE: { status: 409, message: 'The number cannot receive RCS messages' },
  PHONE_REQUIRED: {
    status: 409,
    message: 'Authentication templates need the phone number; the contact is only known by its WhatsApp user ID',
  },
  MARKETING_STOPPED: { status: 409, message: 'The contact stopped WhatsApp marketing messages from this business' },
  AUTH_TEMPLATE_FROM_META: {
    status: 409,
    message:
      'WhatsApp authentication templates are created in WhatsApp Manager or the Twilio Console and imported with a template sync',
  },
  ATTACHMENT_NOT_FOUND: { status: 404, message: 'The attachment file does not exist' },
  ATTACHMENT_TYPE_NOT_ALLOWED: { status: 400, message: 'This file type cannot be sent' },
  ATTACHMENT_TYPE_MISMATCH: { status: 400, message: 'The file content does not match its type or name' },
  ATTACHMENT_URL_INVALID: { status: 400, message: 'The attachment URL is not a public https URL' },
  ATTACHMENT_TOO_LARGE: { status: 400, message: 'The file is larger than the channel allows' },
  ATTACHMENT_UNSUPPORTED: { status: 409, message: 'No channel in the chain can carry this attachment' },
  MEDIA_NOT_READY: { status: 409, message: 'The media file is not available (pending, quarantined or failed)' },
  MEDIA_NOT_STORED: { status: 409, message: 'The media file was not stored (inboundMedia.storage is none)' },
  SANDBOX_ONLY: { status: 403, message: 'Only available when providers.mode is sandbox' },
  WEBHOOK_URL_INVALID: { status: 400, message: 'The webhook URL must be a public https URL' },
});

class MessageGateError extends Error {
  /**
   * @param {keyof CODES|string} code
   * @param {string} [message]
   * @param {object} [details] - Safe, PII-free details (field names, limits).
   */
  constructor(code, message, details) {
    const known = CODES[code];
    super(message || (known ? known.message : code));
    this.name = 'MessageGateError';
    this.code = code;
    this.status = known ? known.status : 400;
    this.details = details || undefined;
  }
}

/**
 * @param {*} error
 * @returns {boolean}
 */
const isMessageGateError = (error) => Boolean(error && error.name === 'MessageGateError' && error.code);

module.exports = { CODES, MessageGateError, isMessageGateError };
