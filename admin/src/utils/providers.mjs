/**
 * Credential fields per provider and channel. Patterns mirror PROVIDER_CONFIG
 * in server/src/core/accounts.js so the wizard reports mistakes inline; the
 * server validates again. Generated values (verify token, Telegram secret)
 * are not asked for.
 */

/**
 * @typedef {object} ProviderField
 * @property {string} name - Config key.
 * @property {'text' | 'boolean'} [type] - Input type (default text).
 * @property {boolean} [secret] - Masked and stored encrypted.
 * @property {boolean} [required] - Must be set.
 * @property {RegExp} [pattern] - Expected format.
 * @property {string} [placeholder] - Example value.
 * @property {boolean} [advanced] - Optional and rarely needed: shown under "Advanced settings" (collapsed).
 */

/** @type {ProviderField[]} */
const TWILIO_CREDENTIALS = [
  { name: 'accountSid', required: true, pattern: /^AC[0-9a-f]{32}$/, placeholder: 'AC…' },
  { name: 'authToken', secret: true, required: true, pattern: /^[0-9a-f]{32}$/ },
];

/**
 * Optional Twilio credentials most accounts never need (an API key instead of
 * the auth token, a shared webhook signing key). They come after the sender
 * fields and start collapsed, so the default form asks only for what every
 * account needs.
 *
 * @type {ProviderField[]}
 */
const TWILIO_ADVANCED = [
  { name: 'apiKeySid', advanced: true, pattern: /^SK[0-9a-f]{32}$/, placeholder: 'SK…' },
  { name: 'apiKeySecret', advanced: true, secret: true, pattern: /^\S{8,128}$/ },
  { name: 'webhookKeyId', advanced: true, pattern: /^[A-Za-z0-9_-]{1,128}$/, placeholder: 'webhooks_sharedkey_…' },
  { name: 'webhookKeySecret', advanced: true, secret: true, pattern: /^\S{8,256}$/ },
];

/** @type {Record<string, ProviderField[]>} */
export const PROVIDER_FIELDS = {
  meta: [
    { name: 'phoneNumberId', required: true, pattern: /^\d{5,25}$/, placeholder: '106540352242922' },
    { name: 'wabaId', required: true, pattern: /^\d{5,25}$/, placeholder: '102290129340398' },
    { name: 'accessToken', secret: true, required: true, pattern: /^\S{10,1024}$/ },
    { name: 'appSecret', secret: true, required: true, pattern: /^\S{8,256}$/ },
    { name: 'appId', pattern: /^\d{5,25}$/, placeholder: '1234567890123456' },
  ],
  telegram: [
    {
      name: 'botToken',
      secret: true,
      required: true,
      pattern: /^\d{3,20}:[A-Za-z0-9_-]{20,80}$/,
      placeholder: '123456789:AA…',
    },
  ],
  seven: [
    { name: 'apiKey', secret: true, required: true, pattern: /^\S{8,256}$/ },
    { name: 'signingKey', secret: true, required: true, pattern: /^\S{8,256}$/ },
    { name: 'senderId', pattern: /^[A-Za-z0-9 ]{1,11}$|^\+?\d{3,16}$/, placeholder: 'MyShop' },
  ],
  twilio: [
    ...TWILIO_CREDENTIALS,
    { name: 'from', pattern: /^\+\d{6,16}$|^[A-Za-z0-9 ]{1,11}$/, placeholder: '+4915123456789' },
    { name: 'messagingServiceSid', pattern: /^MG[0-9a-f]{32}$/, placeholder: 'MG…' },
    ...TWILIO_ADVANCED,
  ],
};

/**
 * Fields that differ for a provider on a specific channel, keyed
 * `channel:provider`. RCS through Twilio sends only through a Messaging
 * Service (the one that holds the approved RCS sender).
 *
 * @type {Record<string, ProviderField[]>}
 */
export const CHANNEL_PROVIDER_FIELDS = {
  'rcs:twilio': [
    ...TWILIO_CREDENTIALS,
    { name: 'messagingServiceSid', required: true, pattern: /^MG[0-9a-f]{32}$/, placeholder: 'MG…' },
    { name: 'twilioFallback', type: 'boolean' },
    ...TWILIO_ADVANCED,
  ],
};

/** Default channel of each provider (Twilio also serves RCS, chosen explicitly). */
export const PROVIDER_CHANNEL = { meta: 'whatsapp', telegram: 'telegram', seven: 'sms', twilio: 'sms' };

/**
 * Options of the "Connect a channel" step, in display order.
 *
 * @type {Array<{id: string, channel: string, provider: string}>}
 */
export const CONNECT_OPTIONS = [
  { id: 'whatsapp', channel: 'whatsapp', provider: 'meta' },
  { id: 'rcs', channel: 'rcs', provider: 'twilio' },
  { id: 'telegram', channel: 'telegram', provider: 'telegram' },
  { id: 'seven', channel: 'sms', provider: 'seven' },
  { id: 'twilio', channel: 'sms', provider: 'twilio' },
];

/**
 * Credential fields for a provider on a channel.
 *
 * @param {string} provider - Provider id.
 * @param {string} [channel] - Channel (defaults to the provider's usual channel).
 * @returns {ProviderField[]} Fields.
 */
export function fieldsFor(provider, channel = PROVIDER_CHANNEL[provider]) {
  return CHANNEL_PROVIDER_FIELDS[`${channel}:${provider}`] || PROVIDER_FIELDS[provider] || [];
}

/**
 * Validates the credential form.
 *
 * @param {string} provider - Provider id.
 * @param {Record<string, string | boolean>} values - Entered values.
 * @param {Record<string, boolean>} [secretsSet] - Secrets already stored (edit mode): empty keeps them.
 * @param {string} [channel] - Channel (RCS changes the Twilio fields).
 * @returns {Record<string, 'required' | 'invalid'>} Errors by field ('from' also when neither sender is set on Twilio SMS).
 */
export function validateCredentials(provider, values, secretsSet = {}, channel = PROVIDER_CHANNEL[provider]) {
  const errors = {};
  const fields = fieldsFor(provider, channel);
  for (const field of fields) {
    if (field.type === 'boolean') continue;
    const value = String(values[field.name] ?? '').trim();
    if (!value) {
      if (field.required && !(field.secret && secretsSet[field.name])) errors[field.name] = 'required';
      continue;
    }
    if (field.pattern && !field.pattern.test(value)) errors[field.name] = 'invalid';
  }
  if (
    provider === 'twilio' &&
    fields.some((f) => f.name === 'from') &&
    !String(values.from ?? '').trim() &&
    !String(values.messagingServiceSid ?? '').trim()
  )
    errors.from = errors.from || 'required';
  return errors;
}

/**
 * Whether the "Advanced settings" of a credential form should start open:
 * when an advanced field holds a value, a stored secret or an error, so
 * nothing the owner set or must fix is hidden.
 *
 * @param {ProviderField[]} fields - Fields of the form.
 * @param {Record<string, string | boolean>} values - Entered values.
 * @param {Record<string, boolean>} [secretsSet] - Secrets already stored (edit mode).
 * @param {Record<string, unknown>} [errors] - Current errors by field.
 * @returns {boolean} Open.
 */
export function advancedOpen(fields, values, secretsSet = {}, errors = {}) {
  return fields
    .filter((field) => field.advanced)
    .some((field) => String(values[field.name] ?? '').trim() || secretsSet[field.name] || errors[field.name]);
}

/**
 * Config object to send: trimmed values, empty text fields left out so stored
 * secrets are kept on edit; boolean fields are always sent.
 *
 * @param {string} provider - Provider id.
 * @param {Record<string, string | boolean>} values - Entered values.
 * @param {string} [channel] - Channel.
 * @returns {Record<string, string | boolean>} Config.
 */
export function credentialPayload(provider, values, channel = PROVIDER_CHANNEL[provider]) {
  const config = {};
  for (const field of fieldsFor(provider, channel)) {
    if (field.type === 'boolean') {
      config[field.name] = values[field.name] === true;
      continue;
    }
    const value = String(values[field.name] ?? '').trim();
    if (value) config[field.name] = value;
  }
  return config;
}

/**
 * Where the owner enters an account's webhook URL, per provider. seven.io
 * posts form fields unless the hook's request method is JSON, which
 * MessageGate needs to read delivery reports and replies
 * (https://docs.seven.io/en/rest-api/endpoints/webhooks); "Test connection"
 * registers it that way (issue #17).
 *
 * @param {(id: string, fallback: string, values?: object) => string} t - Translator.
 * @param {string} provider
 * @returns {string}
 */
export function webhookHint(t, provider) {
  if (provider === 'seven') {
    return t(
      'accounts.webhookUrl.seven',
      'Registered at seven.io automatically on "Test connection" (events "dlr" and "sms_mo", request method JSON).'
    );
  }
  if (provider === 'twilio') {
    return t(
      'accounts.webhookUrl.twilio',
      'Twilio Console: use it as the status callback and the incoming message webhook of the number or Messaging Service.'
    );
  }
  return t('accounts.webhookUrl.hint', 'Enter it in the provider console for delivery and read receipts.');
}

/**
 * Card view of a seven.io webhook registration (`account.webhookRegistration`).
 *
 * @param {(id: string, fallback: string, values?: object) => string} t - Translator.
 * @param {{status: string, code: string|null, managed: number, conflict: boolean} | null} registration
 * @param {(code: string | null) => string | null} explain - Reason text for a code.
 * @returns {{tone: string, label: string, detail: string, canRemove: boolean, conflict: string | null}}
 */
export function webhookRegistrationView(t, registration, explain) {
  const conflict = registration?.conflict
    ? t(
        'accounts.webhook.conflict',
        'seven.io also has a webhook for this URL that does not use the request method JSON. MessageGate cannot read it: delete it in the seven.io dashboard (Developer > Webhooks).'
      )
    : null;
  const canRemove = Boolean(registration?.managed);
  const notRegistered = t('accounts.webhook.notRegistered', 'Not registered');
  if (!registration) {
    return {
      tone: 'neutral',
      label: notRegistered,
      detail: t('accounts.webhook.notTested', '"Test connection" registers the webhook at seven.io.'),
      canRemove: false,
      conflict: null,
    };
  }
  const reason = registration.code ? explain(registration.code) || registration.code : '-';
  switch (registration.status) {
    case 'registered':
      return {
        tone: 'success',
        label: t('accounts.webhook.registered', 'Registered'),
        detail: canRemove
          ? t(
              'accounts.webhook.registered.detail',
              'seven.io sends status reports and inbound SMS to this URL as JSON.'
            )
          : t(
              'accounts.webhook.registered.foreign',
              'A webhook created outside MessageGate already sends status reports and inbound SMS to this URL as JSON. MessageGate leaves it alone.'
            ),
        canRemove,
        conflict,
      };
    case 'removed':
      return {
        tone: 'neutral',
        label: t('accounts.webhook.removed', 'Removed'),
        detail: t(
          'accounts.webhook.removed.detail',
          'Status reports and inbound SMS no longer arrive. "Test connection" registers the webhook again.'
        ),
        canRemove,
        conflict,
      };
    case 'skipped':
      return { tone: 'warning', label: notRegistered, detail: reason, canRemove, conflict };
    default:
      return {
        tone: 'danger',
        label: t('accounts.webhook.failed', 'Registration failed'),
        detail: t('accounts.webhook.failed.detail', '{reason} Check the API key and use "Test connection" again.', {
          reason,
        }),
        canRemove,
        conflict,
      };
  }
}
