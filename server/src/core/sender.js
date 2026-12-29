'use strict';

/**
 * Public send API: validation, contact resolution, consent, routing, the
 * fallback chain (for example RCS → WhatsApp → Telegram → SMS, then e-mail through
 * Magic Mail when the owner turned that on), attachments and dry runs.
 */
const { z } = require('zod');
const { MessageGateError } = require('../utils/errors');
const { hashValue } = require('../utils/crypto');
const { parsePhone } = require('../utils/phone');
const engine = require('../utils/template-engine');
const { isSensitive, telegramText } = require('./message-content');
const { whatsappSessionForm, TELEGRAM_CAPTION } = require('../shared/compose.mjs');
const { contentVariables } = require('../adapters/twilio-content');
const { SENDABLE, remoteOf, statusAt } = require('./approvals');

/**
 * Reply buttons on a free-text message (WhatsApp interactive, Telegram
 * inline keyboard). WhatsApp requires unique button ids and titles:
 * https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-reply-buttons-messages
 */
const replyButtons = z
  .array(
    z
      .object({
        payload: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/),
        title: z.string().trim().min(1).max(20),
      })
      .strict()
  )
  .min(1)
  .max(3)
  .refine((list) => new Set(list.map((b) => b.payload)).size === list.length, {
    message: 'button payloads must be unique',
  })
  .refine((list) => new Set(list.map((b) => b.title.toLowerCase())).size === list.length, {
    message: 'button titles must be unique',
  });

const sendSchema = z
  .object({
    channel: z.enum(['auto', 'whatsapp', 'rcs', 'telegram', 'sms']).default('auto'),
    to: z.string().trim().min(3).max(40).optional(),
    userId: z.number().int().positive().optional(),
    contactId: z.string().max(32).optional(),
    email: z.string().email().max(254).optional(),
    template: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,119}$/)
      .optional(),
    language: z
      .string()
      .regex(/^[a-z]{2,3}(_[A-Z]{2})?$/)
      .optional(),
    variables: z
      .record(z.string().max(60), z.union([z.string().max(1024), z.number(), z.boolean()]))
      .refine((o) => Object.keys(o).length <= 50, { message: 'at most 50 variables' })
      .optional(),
    text: z.string().trim().min(1).max(4096).optional(),
    buttons: replyButtons.optional(),
    attachment: z.record(z.string(), z.unknown()).optional(),
    idempotencyKey: z.string().trim().min(1).max(200).optional(),
    notAfter: z.union([z.date(), z.string().datetime({ offset: true }), z.number().int().positive()]).optional(),
    transactional: z.boolean().default(false),
    // false: do not keep the text of this message in the log (codes, passwords).
    logText: z.boolean().default(true),
    tags: z.array(z.string().max(40)).max(10).default([]),
    accountId: z.string().max(32).optional(),
    // Minutes without a delivery report until the next channel takes over
    // (WhatsApp and RCS); 0 switches it off. Default: the routing setting.
    fallbackAfterMinutes: z.number().int().min(0).max(1440).optional(),
    priority: z.enum(['high', 'normal', 'low']).default('normal'),
    metadata: z
      .record(z.string().max(60), z.union([z.string().max(500), z.number(), z.boolean(), z.null()]))
      .refine((o) => Object.keys(o).length <= 20, { message: 'at most 20 metadata keys' })
      .optional(),
  })
  .strict()
  .refine((v) => Boolean(v.template || v.text || v.attachment), {
    message: 'template, text or attachment is required',
    path: ['template'],
  })
  .refine((v) => !v.buttons || (v.text && !v.template), { message: 'buttons only go with text', path: ['buttons'] })
  .refine((v) => Boolean(v.to || v.userId || v.contactId), {
    message: 'to, userId or contactId is required',
    path: ['to'],
  });

const PRIORITY = { high: 10, normal: 100, low: 200 };
/** Not on WhatsApp, or not reachable there: Meta 131026 and what Twilio makes of it. */
const NOT_ON_WHATSAPP = new Set(['META_131026', 'TWILIO_63003', 'TWILIO_63024']);
/** The contact stopped marketing messages from this business. */
const MARKETING_STOPPED = new Set(['META_131050', 'TWILIO_63033', 'TWILIO_63050']);
/** Limits of an account that the caller cannot see: error and details for `refuses` codes of the adapters. */
const ACCOUNT_LIMITS = {
  TEXT_TOO_LONG: ['INVALID_REQUEST', { field: 'text', reason: 'too_long' }],
  ATTACHMENT_UNSUPPORTED: ['ATTACHMENT_UNSUPPORTED', { reason: 'caption' }],
};
/**
 * Marks an error that concerns one channel, not the request: the next channel may still work.
 *
 * @param {MessageGateError} error
 * @returns {MessageGateError}
 */
const onThisChannel = (error) => Object.assign(error, { channelOnly: true });
const HEADER_KIND = { IMAGE: 'image', VIDEO: 'video', DOCUMENT: 'document' };

/**
 * Masks a phone number or chat id for dry-run output.
 *
 * @param {string|null} value
 * @returns {string|null}
 */
const mask = (value) => {
  if (!value) return null;
  const s = String(value);
  return s.startsWith('+') ? `${s.slice(0, 4)}•••${s.slice(-2)}` : `•••${s.slice(-2)}`;
};

/**
 * @param {import('./context').CoreContext} ctx
 * @param {{settings: object, accounts: object, templates: object, twilioTemplates: object, contacts: object, outbox: object, lookup: object, attachments: object}} deps
 */
function createSender(ctx, deps) {
  /**
   * Picks the channel chain for a request.
   *
   * @param {object} input
   * @param {object} settings
   * @param {string|null} country
   * @returns {string[]}
   */
  function chainFor(input, settings, country) {
    if (input.channel !== 'auto') return [input.channel];
    for (const rule of settings.routing.rules) {
      const keyOk = !rule.templateKeys.length || (input.template && rule.templateKeys.includes(input.template));
      const countryOk = !rule.countries.length || (country && rule.countries.includes(country));
      const tagOk = !rule.tags.length || input.tags.some((t) => rule.tags.includes(t));
      if (keyOk && countryOk && tagOk) return rule.chain;
    }
    return settings.routing.defaultChain;
  }

  /** @param {object} account @param {object} payload @returns {string|null} Why the account cannot send it. */
  const refusal = (account, payload) =>
    ctx.adapter(account.provider).refuses?.(deps.accounts.configOf(account), payload) ?? null;

  /** @param {object} contact */
  const phoneOf = (contact) => contact._e164 || deps.contacts.phoneOf(contact);

  /** @param {object} contact @returns {Promise<{accounts: number[], legacy: boolean, lastAccount: number|null}>} */
  const windowOf = async (contact) =>
    contact.id ? deps.contacts.whatsappWindow(contact) : { accounts: [], legacy: false, lastAccount: null };

  /**
   * WhatsApp number through which a contact can be written to without a
   * template: the 24-hour window is per business phone number.
   *
   * @param {object} contact
   * @param {number|null} accountId - Account the caller asked for.
   * @returns {Promise<{open: boolean, accountId: number|null}>}
   */
  async function openWindow(contact, accountId) {
    const window = await windowOf(contact);
    if (accountId) return { open: window.accounts.includes(accountId) || window.legacy, accountId };
    if (!window.accounts.length) return { open: window.legacy, accountId };
    const active = new Set((await deps.accounts.forChannel('whatsapp')).map((a) => a.id));
    const usable = window.accounts.find((id) => active.has(id)) ?? null;
    return { open: Boolean(usable) || window.legacy, accountId: usable };
  }

  /**
   * File that belongs to a template (cross-channel messages). WhatsApp keeps
   * its own in the header, and a Twilio Content card already contains it.
   *
   * @param {string} channel
   * @param {object|null} template
   * @returns {Promise<object|null>}
   */
  async function templateFile(channel, template) {
    const media = template?.content.media;
    if (!media || (channel === 'rcs' && template.content.contentSid)) return null;
    return deps.attachments.resolve({ fileId: media.fileId });
  }

  /**
   * Whether every bot that may send this message reports poll votes. Bots
   * connected before 1.7 do so after the next "Test connection"; until then
   * a poll is sent as buttons, so that no answer gets lost.
   *
   * @param {number|null} accountId
   * @returns {Promise<boolean>}
   */
  async function pollsReported(accountId) {
    const accounts = accountId
      ? [await deps.accounts.getRowById(accountId)]
      : await deps.accounts.forChannel('telegram');
    return accounts.every((account) => account && deps.accounts.receivesPolls(account));
  }

  /**
   * Checks whether a channel can reach the contact for this request.
   *
   * @param {string} channel
   * @param {object} contact - contact row (or a virtual one in dry runs)
   * @param {object} seed - template key, language, variables, text, transactional
   * @param {object} settings
   * @param {object|null} given - resolved attachment of the request
   * @returns {Promise<{ok: true, template: object|null, to: string, accountId: number|null, accounts: object[], file: object|null, plan: object|null, session: string|null}|{ok: false, code: string}>}
   *   `accounts`: rows that may send it, in order; `session`: WhatsApp form for a message inside the 24-hour window instead of the template
   */
  async function eligible(channel, contact, seed, settings, given) {
    let template = null;
    let templateRow = null;
    // A cross-channel message can go out in its native window form, which
    // needs no approval and can show a list.
    let sessionForm = null;
    if (seed.template) {
      templateRow = await deps.templates.resolve(channel, seed.template, seed.language);
      if (!templateRow) return { ok: false, code: 'UNKNOWN_TEMPLATE' };
      template = deps.templates.toDto(templateRow);
      if (channel === 'whatsapp' && template.compositionId) sessionForm = whatsappSessionForm(template.content);
      const approved = SENDABLE.includes(template.approvalStatus);
      if ((channel === 'whatsapp' || channel === 'rcs') && !approved && !sessionForm)
        return { ok: false, code: 'TEMPLATE_NOT_APPROVED' };
    }
    let to;
    if (channel === 'telegram') {
      to = deps.contacts.chatIdOf(contact);
      if (!to) return { ok: false, code: 'NOT_LINKED' };
    } else {
      to = phoneOf(contact);
      if (!to && channel === 'whatsapp') {
        // Username users may be known only by their BSUID; Meta sends to it
        // with `recipient`. Authentication templates (one-tap, zero-tap,
        // copy code) need a phone number.
        to = deps.contacts.waUserIdOf(contact);
        if (to && template?.category === 'AUTHENTICATION') return { ok: false, code: 'PHONE_REQUIRED' };
      }
      if (!to) return { ok: false, code: 'INVALID_PHONE' };
      if (channel === 'whatsapp' && deps.contacts.waKnownUnreachable(contact)) return { ok: false, code: 'SUPPRESSED' };
      if (channel === 'rcs' && deps.contacts.rcsKnownNotCapable(contact)) return { ok: false, code: 'RCS_NOT_CAPABLE' };
    }
    if (channel === 'whatsapp' && template?.category === 'MARKETING' && contact.wa_marketing_stop_at) {
      return { ok: false, code: 'MARKETING_STOPPED' };
    }
    if (contact.id && (await deps.contacts.suppression(contact.id, channel))) return { ok: false, code: 'SUPPRESSED' };
    const authException = seed.transactional && template && template.category === 'AUTHENTICATION';
    if (settings.requireConsent && !authException) {
      const consent = contact.id ? await deps.contacts.consentStatus(contact.id, channel) : 'none';
      if (consent !== 'granted') return { ok: false, code: 'NO_CONSENT' };
    }
    let accountId = null;
    let accounts;
    if (seed.accountId) {
      const account = await deps.accounts.getRow(seed.accountId);
      if (!account || account.channel !== channel || !account.is_active) return { ok: false, code: 'NO_ACCOUNT' };
      accountId = account.id;
      accounts = [account];
    } else {
      accounts = await deps.accounts.forChannel(channel);
      if (!accounts.length) return { ok: false, code: 'NO_ACCOUNT' };
    }
    let session = null;
    if (channel === 'whatsapp') {
      // Meta and Twilio approve a template separately: it can only go out
      // through an account whose provider approved it.
      const able = accounts.filter(
        (a) => !template || SENDABLE.includes(statusAt(templateRow, a, deps.accounts.configOf(a)))
      );
      if (!seed.template || sessionForm) {
        const window = await openWindow(contact, accountId);
        if (!seed.template && !window.open) return { ok: false, code: 'WINDOW_CLOSED' };
        // An approved template stays the first choice, except for a list,
        // which only exists inside the window.
        if (window.open && sessionForm && (!able.length || sessionForm === 'list')) session = sessionForm;
        if (window.open && window.accountId && (!seed.template || session)) {
          accountId = window.accountId;
          accounts = accounts.filter((a) => a.id === accountId);
        }
      }
      if (!session) {
        if (!able.length) return { ok: false, code: 'TEMPLATE_NOT_APPROVED' };
        if (template) accounts = able;
        // A user ID is only valid for the Meta business portfolio of the
        // number the person wrote to.
        if (!accountId && !phoneOf(contact)) {
          const { lastAccount } = await windowOf(contact);
          const known = accounts.find((a) => a.id === lastAccount);
          if (known) [accountId, accounts] = [known.id, [known]];
        }
      }
    }
    let plan = null;
    let file = given;
    if (!file) {
      try {
        file = await templateFile(channel, template);
      } catch (error) {
        // The file was removed from the media library: try the next channel.
        if (!error?.code) throw error;
        return { ok: false, code: error.code };
      }
    }
    if (file) {
      // RCS with Twilio's own SMS fallback may turn into an MMS (5 MB).
      let mmsFallback = false;
      if (channel === 'rcs') {
        const candidates = accountId
          ? [await deps.accounts.getRowById(accountId)]
          : await deps.accounts.forChannel(channel);
        mmsFallback = candidates.some((a) => a && deps.accounts.configOf(a).twilioFallback === true);
      }
      if (channel === 'whatsapp') {
        // Twilio takes smaller files than Meta: accounts that cannot carry this one are left out.
        const plans = accounts.map((a) => deps.attachments.plan(channel, file, { provider: a.provider }));
        accounts = accounts.filter((_, i) => plans[i].mode !== 'unsupported');
        plan = plans.find((p) => p.mode !== 'unsupported') || plans[0];
      } else plan = deps.attachments.plan(channel, file, { mmsFallback });
      if (plan.mode === 'unsupported') return { ok: false, code: plan.code };
      if (channel === 'whatsapp' && template) {
        const kind = HEADER_KIND[template.content.header?.format];
        if (kind !== file.kind) return { ok: false, code: 'ATTACHMENT_UNSUPPORTED' };
      }
      if (channel === 'rcs' && template?.content.contentSid) return { ok: false, code: 'ATTACHMENT_UNSUPPORTED' };
    }
    const approvals = channel === 'whatsapp' && templateRow ? remoteOf(templateRow) : {};
    return { ok: true, template, to, accountId, accounts, approvals, file, plan, session };
  }

  /**
   * Approved WhatsApp template as each provider wants it: Meta takes the
   * components, a Twilio account the id of its own copy with numbered
   * variables. A message can then go out through whichever account works.
   *
   * @param {object} payload - From `engine.render`.
   * @param {object} check - Result of `eligible`.
   * @param {object} seed
   * @param {{link: string}|null} headerMedia
   * @returns {object}
   * @throws {MessageGateError} MISSING_VARIABLE, ATTACHMENT_UNSUPPORTED when no account can take it
   */
  function forProviders(payload, { template, accounts, approvals }, seed, headerMedia) {
    const meta = accounts.some((a) => a.provider === 'meta');
    const values = engine.valuesOf(template, seed.variables);
    const twilio = {};
    let problem = null;
    for (const account of accounts.filter((a) => a.provider === 'twilio')) {
      const { accountSid } = deps.accounts.configOf(account);
      const approval = approvals[`twilio:${accountSid}`];
      const filled = contentVariables(approval, values, headerMedia?.link ?? null);
      if (filled.code) problem = filled;
      else twilio[accountSid] = { contentSid: approval.id, contentVariables: filled.contentVariables };
    }
    const viaTwilio = Object.keys(twilio).length > 0;
    if (!meta && !viaTwilio)
      throw onThisChannel(new MessageGateError(problem.code, undefined, { field: problem.field }));
    return { ...payload, ...(meta ? {} : { meta: false }), ...(viaTwilio ? { twilio } : {}) };
  }

  /**
   * Renders the payload for an eligible channel and checks that an account
   * can carry it: Twilio takes shorter texts and no text next to a PDF or
   * video. Leaving something out would go unnoticed.
   *
   * @param {string} channel
   * @param {object} check - Result of `eligible`.
   * @param {object} seed
   * @param {{settings: object, dryRun: boolean}} options
   * @returns {Promise<{payload: object, preview?: string}>}
   * @throws {MessageGateError} MISSING_VARIABLE, INVALID_VARIABLE, INVALID_REQUEST, ATTACHMENT_UNSUPPORTED
   */
  async function renderFor(channel, check, seed, options) {
    const rendered = await build(channel, check, seed, options);
    if (channel !== 'whatsapp' || rendered.payload.kind === 'template') return rendered;
    const reasons = check.accounts.map((account) => refusal(account, rendered.payload));
    if (!reasons.length || !reasons.every(Boolean)) return rendered;
    const [code, details] = ACCOUNT_LIMITS[reasons[0]];
    throw onThisChannel(new MessageGateError(code, undefined, details));
  }

  /**
   * Builds the payload for an eligible channel.
   *
   * @param {string} channel
   * @param {object} check - Result of `eligible`.
   * @param {object} seed
   * @param {{settings: object, dryRun: boolean}} options
   * @returns {Promise<{payload: object, preview?: string}>}
   */
  async function build(channel, check, seed, { settings, dryRun }) {
    const { template, accountId, file, plan, session } = check;
    const link = () => deps.attachments.createLink(file, settings.attachments.linkTtlHours, { dryRun });
    let rendered;
    if (template) {
      let headerMedia = null;
      if (channel === 'whatsapp' && HEADER_KIND[template.content.header?.format]) {
        if (file) headerMedia = { link: file.url, filename: file.filename };
        else if (template.content.header.fileId) {
          const fallback = await deps.attachments.resolve({ fileId: template.content.header.fileId });
          headerMedia = { link: fallback.url, filename: fallback.filename };
        }
      }
      try {
        rendered = engine.render(template, seed.variables || {}, {
          headerMedia,
          session,
          pollAsButtons: Boolean(template.content.poll) && !(await pollsReported(accountId)),
        });
      } catch (error) {
        throw new MessageGateError(error.code || 'INVALID_VARIABLE', undefined, error.details);
      }
      if (channel === 'whatsapp' && !session)
        rendered.payload = forProviders(rendered.payload, check, seed, headerMedia);
      if (channel === 'telegram')
        rendered.html = [rendered.payload.text, engine.escapeHtml(rendered.payload.question || '')]
          .filter(Boolean)
          .join('\n\n');
    } else {
      const text = engine.clean(seed.text || '');
      if (channel === 'whatsapp') {
        if (seed.buttons?.length) {
          rendered = {
            payload: {
              kind: 'buttons',
              text: engine.safeSlice(text, 1024),
              buttons: seed.buttons.map((b) => ({ id: b.payload, title: engine.clean(b.title) })),
            },
          };
        } else rendered = { payload: { kind: 'text', text: engine.safeSlice(text, 4096) } };
      } else if (channel === 'telegram') {
        rendered = { payload: { text: engine.escapeHtml(text) } };
        if (seed.buttons?.length) {
          rendered.payload.buttons = seed.buttons.map((b) => ({ payload: b.payload, title: engine.clean(b.title) }));
        }
      } else if (channel === 'rcs') rendered = { payload: { kind: 'rcs', text: engine.safeSlice(text, 1600) } };
      else rendered = { payload: { text: engine.safeSlice(text, 1600) } };
      rendered.preview = text || null;
    }
    if (!file || !plan) return rendered;

    const payload = rendered.payload;
    if (channel === 'whatsapp') {
      if (template) return rendered; // the header carries the file
      if (payload.kind === 'buttons' || String(payload.text).length > 1024) {
        throw new MessageGateError('ATTACHMENT_UNSUPPORTED', undefined, { reason: 'caption' });
      }
      return {
        ...rendered,
        payload: {
          kind: 'media',
          mediaType: file.kind,
          link: file.url,
          caption: payload.text,
          filename: file.filename,
        },
      };
    }
    if (channel === 'rcs') return { ...rendered, payload: { ...payload, mediaUrl: file.url } };
    if (channel === 'telegram' && payload.kind === 'poll') {
      if (plan.mode === 'photo') return { ...rendered, payload: { ...payload, photo: file.url } };
      const url = engine.escapeHtml(await link());
      const text = [payload.text, url].filter(Boolean).join('\n\n');
      if (engine.telegramVisibleLength(text) > TELEGRAM_CAPTION) {
        throw new MessageGateError('ATTACHMENT_UNSUPPORTED', undefined, { reason: 'caption' });
      }
      return { ...rendered, payload: { ...payload, text } };
    }
    if (channel === 'telegram') {
      if ((plan.mode === 'photo' || plan.mode === 'document') && engine.telegramVisibleLength(payload.text) <= 1024) {
        return {
          ...rendered,
          payload: { kind: plan.mode, url: file.url, caption: payload.text, buttons: payload.buttons },
        };
      }
      const url = await link();
      // The Bot API counts at most 4096 visible characters; keep room for the link.
      const text = engine.truncateTelegramText(payload.text, 4096 - url.length - 2);
      return {
        ...rendered,
        payload: { ...payload, text: [text, engine.escapeHtml(url)].filter(Boolean).join('\n\n') },
      };
    }
    // Numbered answers stay the last thing in the message, after the link.
    const tail = rendered.tail ? `\n\n${rendered.tail}` : '';
    const own = tail ? payload.text.slice(0, -tail.length) : payload.text;
    const url = await link();
    const room = 1600 - url.length - 1 - tail.length;
    return {
      ...rendered,
      payload: { text: `${[engine.safeSlice(own, room), url].filter(Boolean).join('\n')}${tail}` },
    };
  }

  /**
   * What the message log keeps of a message, or null when nothing may be kept:
   * switched off in the settings or for this message, or a one-time code.
   *
   * @param {string} channel
   * @param {object|null} template
   * @param {object} seed
   * @param {object} rendered - Result of `renderFor`.
   * @param {object|null} file - Resolved attachment.
   * @param {object} settings
   * @returns {Promise<{text: string|null, buttons: string[], attachment: object|null}|null>}
   */
  async function logContent(channel, template, seed, rendered, file, settings) {
    if (!settings.retention.storeText || seed.logText === false || isSensitive(template)) return null;
    // An SMS fallback of a WhatsApp authentication template carries the code too.
    if (template && (await deps.templates.isAuthenticationKey(template.key))) return null;
    const content = template?.content;
    // The options of a poll are its buttons; an SMS has its answers in the text.
    const options = content?.poll ? content.answers.options : [];
    const buttons = template ? [...options, ...(content.buttons || [])] : seed.buttons || [];
    return {
      text: channel === 'telegram' && template ? telegramText(rendered.html) : (rendered.preview ?? null),
      buttons: buttons.map((b) => b.text || b.title).filter(Boolean),
      attachment: file ? { filename: file.filename || null, mimeType: file.mimeType || null } : null,
    };
  }

  /**
   * Sends the e-mail step through Magic Mail when installed and configured.
   * E-mail is opt-in (`fallback.emailEnabled`, off by default); MessageGate
   * never sends e-mail itself.
   *
   * @param {object} seed
   * @param {object} settings
   * @param {number} notAfter
   * @param {string} idempotencyKey
   * @param {boolean} [dryRun]
   * @returns {Promise<{ok: boolean, code?: string}>}
   */
  async function sendEmail(seed, settings, notAfter, idempotencyKey, dryRun = false) {
    if (
      !settings.fallback.emailEnabled ||
      !ctx.magicMail ||
      !seed.email ||
      !settings.fallback.emailTemplateReferenceId
    ) {
      return { ok: false, code: 'NO_ROUTE' };
    }
    if (dryRun) return { ok: true };
    try {
      await ctx.magicMail.send(
        {
          to: seed.email,
          templateReferenceId: settings.fallback.emailTemplateReferenceId,
          templateData: { ...(seed.variables || {}), text: seed.text || '' },
          type: seed.transactional ? 'transactional' : 'notification',
        },
        { notAfter: new Date(notAfter), idempotencyKey, idempotencyScope: 'magic-messagegate' }
      );
      return { ok: true };
    } catch (error) {
      ctx.log.warn(`[magic-messagegate] e-mail fallback failed: ${error?.code || error?.name || 'Error'}`);
      return { ok: false, code: 'EMAIL_FAILED' };
    }
  }

  /**
   * Whether an installation uses a channel for this request. A channel in
   * the order that was never set up (no account, no such template) is no
   * reason to name in an error or in the log.
   *
   * @param {{channel: string, code: string}} skipped
   * @param {object} seed
   * @returns {Promise<boolean>}
   */
  async function inUse({ channel, code }, seed) {
    if (channel === 'email' || (seed.template && code !== 'UNKNOWN_TEMPLATE')) return true;
    return (await deps.accounts.forChannel(channel)).length > 0;
  }

  /**
   * Tries the channels of a chain in order and queues the first reachable
   * one. The channels passed over are kept with the message.
   *
   * @param {object} contact
   * @param {string[]} chain
   * @param {object} seed
   * @param {object} options - notAfter, notAfterFixed, idempotencyHash, source, priority, metadata, fallbackOf, idempotencyBase
   * @returns {Promise<object>}
   */
  async function route(contact, chain, seed, options) {
    const settings = await deps.settings.get();
    const given = seed.attachment ? await deps.attachments.resolve(seed.attachment) : null;
    const skipped = [];
    const limits = new Map();
    let unusedCode = null;
    const skip = async (channel, code, field) => {
      if (await inUse({ channel, code }, seed)) skipped.push({ channel, code, ...(field ? { field } : {}) });
      else unusedCode = unusedCode || code;
    };
    for (let i = 0; i < chain.length; i += 1) {
      const channel = chain[i];
      if (channel === 'email') {
        const mail = await sendEmail(seed, settings, options.notAfter, `${options.idempotencyBase}:email`);
        if (mail.ok) return { id: null, status: 'handed-to-email', channel: 'email', duplicate: false };
        await skip(channel, mail.code);
        continue;
      }
      const check = await eligible(channel, contact, seed, settings, given);
      if (!check.ok) {
        await skip(channel, check.code);
        continue;
      }
      let rendered;
      try {
        rendered = await renderFor(channel, check, seed, { settings, dryRun: false });
      } catch (error) {
        // The first send reports wrong input to the caller. Later nobody is
        // there to correct it (or the template changed meanwhile), and the
        // next channel may still reach the contact.
        const later = Boolean(options.fallbackOf) && error instanceof MessageGateError;
        if (error?.code !== 'ATTACHMENT_UNSUPPORTED' && !error?.channelOnly && !later) throw error;
        limits.set(channel, error);
        await skip(channel, error.code, error.details?.variable || error.details?.field);
        continue;
      }
      const answers = check.template?.content.answers;
      const rest = chain.slice(i + 1);
      const { row, duplicate } = await deps.outbox.enqueue({
        channel,
        accountId: check.accountId,
        templateId: check.template ? ((await deps.templates.getRow(check.template.id))?.id ?? null) : null,
        templateKey: check.template ? check.template.key : null,
        contactId: contact.id,
        to: check.to,
        payload: rendered.payload,
        content: await logContent(channel, check.template, seed, rendered, check.file, settings),
        answers: answers
          ? {
              ...(answers.multiple ? { multiple: true } : {}),
              options: answers.options.map(({ title, payload }) => ({ title, payload })),
            }
          : null,
        seed: { ...seed, chain: rest },
        notAfter: options.notAfter,
        notAfterFixed: options.notAfterFixed,
        idempotencyHash: options.idempotencyHash,
        chain: rest,
        advanceAfterMinutes: rest.length
          ? (seed.fallbackAfterMinutes ?? settings.routing.nextChannelAfterMinutes)
          : null,
        skipped,
        fallbackOf: options.fallbackOf ?? null,
        source: options.source,
        // Inside the 24-hour window Meta bills no template category.
        costCategory: check.template && !check.session ? check.template.category : null,
        transactional: seed.transactional,
        metadata: options.metadata,
        priority: options.priority,
      });
      return { id: row.document_id, status: row.status, channel: row.channel, duplicate };
    }
    // The reasons per channel are for the log, not part of the API error.
    const known = limits.get(skipped[0]?.channel);
    throw Object.assign(known || new MessageGateError(skipped[0]?.code || unusedCode || 'NO_ROUTE'), { skipped });
  }

  /**
   * Validates input and resolves the contact (shared by send and dry run).
   *
   * @param {object} input
   * @param {{dryRun: boolean}} options
   * @returns {Promise<{data: object, settings: object, contact: object}>}
   */
  async function prepare(input, { dryRun }) {
    const parsed = sendSchema.safeParse(input || {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new MessageGateError('INVALID_REQUEST', undefined, {
        field: String(issue.path[0] ?? ''),
        reason: issue.message.slice(0, 120),
      });
    }
    const data = parsed.data;
    const settings = await deps.settings.get();
    let contact;
    if (data.contactId) {
      contact = await deps.contacts.getRow(data.contactId);
      if (!contact) throw new MessageGateError('NOT_FOUND', 'Contact not found');
    } else if (data.to) {
      if (dryRun) {
        const p = parsePhone(data.to, settings.defaultCountry);
        if (!p.valid) throw new MessageGateError('INVALID_PHONE');
        const existing = await deps.contacts.getRowByPhone(p.e164);
        contact = existing || {
          id: null,
          _e164: p.e164,
          country: p.country,
          wa_reachability: 'unknown',
          locale: null,
        };
      } else {
        contact = (
          await deps.contacts.upsertByPhone(data.to, { country: settings.defaultCountry, userId: data.userId })
        ).row;
      }
    } else {
      contact = await deps.contacts.byUser(data.userId);
      if (!contact) throw new MessageGateError('NOT_FOUND', 'No contact is linked to this user');
    }
    if (data.channel !== 'telegram') {
      const e164 = phoneOf(contact);
      if (e164 && (await deps.lookup.isInactive(e164, { spendBudget: !dryRun }))) {
        throw new MessageGateError('NUMBER_INACTIVE');
      }
    }
    return { data, settings, contact };
  }

  /**
   * @param {object} data
   * @param {object} contact
   * @returns {object}
   */
  const seedOf = (data, contact) => ({
    template: data.template || null,
    language: data.language || contact.locale || null,
    variables: data.variables || {},
    text: data.text || null,
    buttons: data.buttons || null,
    attachment: data.attachment || null,
    transactional: data.transactional,
    logText: data.logText,
    email: data.email || null,
    accountId: data.accountId || null,
    fallbackAfterMinutes: data.fallbackAfterMinutes ?? null,
    tags: data.tags,
  });

  const api = {
    sendSchema,

    /**
     * Queues a message, or with `dryRun` only plans it.
     *
     * @param {object} input - See AGENTS.md "send input".
     * @param {{source?: string, keyScope?: string, dryRun?: boolean}} [options]
     * @returns {Promise<{id: string|null, status: string, channel: string, duplicate: boolean}|object>}
     */
    async send(input, options = {}) {
      if (options.dryRun) return api.preview(input, options);
      const { data, contact } = await prepare(input, { dryRun: false });
      const now = ctx.now();
      const notAfter = data.notAfter
        ? new Date(data.notAfter).getTime()
        : now + ctx.config.defaultNotAfterHours * 3_600_000;
      if (!Number.isFinite(notAfter)) throw new MessageGateError('INVALID_REQUEST', undefined, { field: 'notAfter' });
      if (notAfter <= now) throw new MessageGateError('DEADLINE_PASSED');

      const scope = `${options.keyScope || options.source || 'api'}`;
      const idempotencyBase = data.idempotencyKey
        ? `${scope}:${data.idempotencyKey}`
        : `${scope}:auto:${now}:${Math.round(ctx.random() * 1e9)}`;
      const seed = seedOf(data, contact);
      const settings = await deps.settings.get();
      const chain = chainFor(data, settings, contact.country);
      return route(contact, chain, seed, {
        notAfter,
        notAfterFixed: Boolean(data.notAfter),
        idempotencyHash: data.idempotencyKey ? hashValue(idempotencyBase, 'idempotency', ctx.encryptionKey) : null,
        idempotencyBase,
        source: (options.source || 'api').slice(0, 16),
        priority: PRIORITY[data.priority],
        metadata: data.metadata,
      });
    },

    /**
     * Dry run: validates, resolves the route and renders the payload of the
     * channel that would be used, without queuing, sending, charging or
     * creating a contact. Phone numbers are masked; secrets never appear.
     *
     * @param {object} input - Same as `send`.
     * @returns {Promise<{dryRun: true, valid: boolean, errors: Array<{code: string, field?: string}>, chain: string[], steps: Array<{channel: string, eligible: boolean, code?: string}>, channel: string|null, account: object|null, to: string|null, payload: object|null, preview: string|null, attachment: object|null}>}
     */
    async preview(input) {
      const limits = new Map();
      const out = {
        dryRun: true,
        valid: false,
        errors: [],
        chain: [],
        steps: [],
        channel: null,
        account: null,
        to: null,
        payload: null,
        preview: null,
        attachment: null,
      };
      try {
        const { data, settings, contact } = await prepare(input, { dryRun: true });
        const seed = seedOf(data, contact);
        out.chain = chainFor(data, settings, contact.country);
        const given = seed.attachment ? await deps.attachments.resolve(seed.attachment) : null;
        const describe = (f) => ({ source: f.source, mimeType: f.mimeType, filename: f.filename, size: f.size });
        if (given) out.attachment = describe(given);
        for (const channel of out.chain) {
          if (channel === 'email') {
            const mail = await sendEmail(seed, settings, ctx.now() + 60_000, 'dry-run', true);
            out.steps.push(mail.ok ? { channel, eligible: true } : { channel, eligible: false, code: mail.code });
            if (mail.ok && !out.channel) out.channel = 'email';
            continue;
          }
          const check = await eligible(channel, contact, seed, settings, given);
          if (!check.ok) {
            out.steps.push({ channel, eligible: false, code: check.code });
            continue;
          }
          if (out.channel) {
            out.steps.push({ channel, eligible: true });
            continue;
          }
          let rendered;
          try {
            rendered = await renderFor(channel, check, seed, { settings, dryRun: true });
          } catch (error) {
            if (error?.code !== 'ATTACHMENT_UNSUPPORTED' && !error?.channelOnly) throw error;
            limits.set(channel, error);
            out.steps.push({ channel, eligible: false, code: error.code });
            continue;
          }
          out.steps.push({ channel, eligible: true, ...(check.plan ? { attachmentMode: check.plan.mode } : {}) });
          if (check.file && !out.attachment) out.attachment = describe(check.file);
          out.channel = channel;
          out.to = mask(check.to);
          out.payload = rendered.payload;
          out.preview = rendered.preview ?? null;
          const account = check.accounts[0];
          out.account = account ? { id: account.document_id, provider: account.provider, name: account.name } : null;
        }
        if (!out.channel) {
          const failed = out.steps.filter((s) => s.code);
          const used = await Promise.all(failed.map((step) => inUse(step, seed)));
          const first = failed.find((_, i) => used[i]) || failed[0];
          const field = limits.get(first?.channel)?.details?.field;
          out.errors.push({ code: first?.code || 'NO_ROUTE', ...(field ? { field } : {}) });
        }
        out.valid = out.errors.length === 0;
      } catch (error) {
        if (!error?.code) throw error;
        out.errors.push({ code: error.code, ...(error.details?.field ? { field: error.details.field } : {}) });
      }
      return out;
    },

    /**
     * Failure handler for the outbox: marks WhatsApp reachability, marketing
     * opt-out and blocks, RCS capability, and runs the next step of the
     * fallback chain. Codes:
     * https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes ,
     * https://www.twilio.com/docs/api/errors
     * Called for terminal failures, which are always "not delivered", and
     * with `NOT_DELIVERED_IN_TIME` when the owner's time limit has passed.
     * One message has at most one successor, however often this runs.
     *
     * @param {object} row - message row
     * @param {string} code
     * @returns {Promise<object|null>} What took over; `{ code, skipped }` when no remaining channel
     *   could; null when there was nothing to try.
     */
    async onFailure(row, code) {
      if (row.contact_id && row.channel === 'whatsapp' && NOT_ON_WHATSAPP.has(code)) {
        await deps.contacts.setWhatsappReachability(row.contact_id, 'unreachable');
      }
      if (row.contact_id && row.channel === 'whatsapp' && MARKETING_STOPPED.has(code)) {
        await deps.contacts.setWhatsappMarketing(row.contact_id, true);
      }
      // 130403: WhatsApp blocks the conversation (the business blocked the
      // user); stop until someone lifts the suppression.
      if (row.contact_id && row.channel === 'whatsapp' && code === 'META_130403') {
        await deps.contacts.suppress(row.contact_id, 'whatsapp', 'whatsapp_blocked');
      }
      if (row.contact_id && row.channel === 'rcs' && code === 'TWILIO_63036') {
        await deps.contacts.setRcsCapability(row.contact_id, 'not_capable');
      }
      if (row.contact_id && row.channel === 'telegram' && code === 'TG_403') {
        await deps.contacts.suppress(row.contact_id, 'telegram', 'blocked_bot');
      }
      await deps.twilioTemplates.learn(row, code, deps.outbox.payloadOf(row)?.payload ?? null);
      const chain = JSON.parse(row.chain || '[]');
      if (!chain.length || row.advanced_at || !row.contact_id || Number(row.not_after) <= ctx.now()) return null;
      const successor = await deps.outbox.fallbackFor(row.id);
      if (successor) return { id: successor.document_id, channel: successor.channel, duplicate: true };
      const sealed = deps.outbox.payloadOf(row);
      if (!sealed?.seed) return null;
      const contact = await deps.contacts.getRowById(row.contact_id);
      if (!contact) return null;
      const idempotencyBase = `fallback:${row.document_id}`;
      try {
        const result = await route(contact, chain, sealed.seed, {
          notAfter: Number(row.not_after),
          notAfterFixed: Boolean(row.not_after_fixed),
          // Without the channel, so that two processes that choose different
          // channels for the same message still create only one successor.
          idempotencyHash: hashValue(idempotencyBase, 'idempotency', ctx.encryptionKey),
          idempotencyBase,
          fallbackOf: row.id,
          source: 'fallback',
          priority: Number(row.priority),
          metadata: JSON.parse(row.metadata || 'null') || undefined,
        });
        if (result.duplicate) return result;
        ctx.emit('messagegate.message.fallback', {
          messageId: row.document_id,
          channel: result.channel,
          templateKey: row.template_key || null,
          status: 'fallback',
          code,
          at: ctx.now(),
        });
        return result;
      } catch (error) {
        // A technical error (database busy) is not "no channel": the outbox
        // tries again, because the message keeps its due time.
        if (!(error instanceof MessageGateError)) throw error;
        ctx.log.info(`[magic-messagegate] no fallback for ${row.document_id}: ${error.code || 'NO_ROUTE'}`);
        return { code: error.code || 'NO_ROUTE', skipped: error.skipped || [] };
      }
    },
  };
  return api;
}

module.exports = { createSender, sendSchema };
