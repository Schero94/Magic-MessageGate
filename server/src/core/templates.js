'use strict';

/**
 * Message templates per channel and language.
 *
 * WhatsApp templates must be approved by Meta before they can be sent
 * outside the 24-hour window; they start as DRAFT, become PENDING after they
 * are submitted and follow Meta's status from then on (sync or webhook). An
 * installation that sends WhatsApp through Twilio gets the approval there
 * (twilio-templates.js); both can exist side by side (approvals.js).
 * Telegram and SMS templates need no review and are APPROVED on save.
 * RCS templates with plain text (optionally one image/file URL) are APPROVED
 * on save; a rich card with a title or buttons becomes a Twilio Content
 * template ("Create on Twilio") and is APPROVED once it has a Content SID.
 */
const { z } = require('zod');
const { T } = require('../store/schema');
const { MessageGateError } = require('../utils/errors');
const engine = require('../utils/template-engine');
const { newId, parseJson } = require('./context');
const { summary } = require('./approvals');

const { numberedAnswers, defaultPrompt } = require('../shared/compose.mjs');

const KEY = /^[a-z][a-z0-9_]{0,119}$/;
const LANGUAGE = /^[a-z]{2,3}(_[A-Z]{2})?$/;
const TEMPLATE_KEY = KEY;
const TEMPLATE_LANGUAGE = LANGUAGE;

const variableDef = z
  .object({
    name: z.string().regex(/^([a-z][a-z0-9_]{0,59}|[1-9][0-9]?)$/),
    label: z.string().trim().max(80).optional(),
    example: z.string().max(200).optional(),
    required: z.boolean().default(true),
    maxLength: z.number().int().min(1).max(1024).default(256),
  })
  .strict();

const PAYLOAD = /^[A-Za-z0-9_.:-]{1,64}$/;
const PHONE = /^\+\d{6,16}$/;

/**
 * Answers a message offers, set by cross-channel messages: numbered in an
 * SMS, options of a Telegram poll, rows of a WhatsApp list, and the way back
 * from "1" to the payload.
 */
const answersContent = z
  .object({
    kind: z.enum(['buttons', 'list', 'poll']),
    multiple: z.boolean().optional(),
    label: z.string().trim().min(1).max(20).optional(),
    prompt: z.string().max(160).optional(),
    options: z
      .array(
        z
          .object({
            title: z.string().trim().min(1).max(40),
            payload: z.string().regex(PAYLOAD),
            description: z.string().trim().min(1).max(72).optional(),
          })
          .strict()
      )
      .min(1)
      .max(10),
  })
  .strict();

/**
 * What a provider stores and approves. The answers are our own notes on the
 * buttons and the text (list label, way back from "1"), so changing only them
 * must not cost an approval.
 *
 * @param {object} content
 * @returns {object}
 */
const reviewed = ({ answers: _answers, ...content }) => content;

/**
 * @param {object} answers
 * @param {{language: string}} template
 * @returns {object} Answers with the instruction for an SMS.
 */
const withPrompt = (answers, { language }) => ({
  ...answers,
  prompt: answers.prompt || defaultPrompt(language, answers.multiple),
});

/** File of the media library that belongs to the template. */
const mediaContent = z
  .object({ fileId: z.number().int().positive(), format: z.enum(['IMAGE', 'DOCUMENT', 'VIDEO']) })
  .strict();

const whatsappContent = z
  .object({
    header: z
      .object({
        format: z.enum(['TEXT', 'IMAGE', 'DOCUMENT', 'VIDEO']),
        text: z.string().max(60).optional(),
        mediaId: z
          .string()
          .regex(/^\d{1,30}$/)
          .optional(),
        // Media-library file: the sample uploaded to Meta on submit and the
        // default header media at send time (a per-message attachment wins).
        fileId: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    body: z.string().trim().min(1).max(1024),
    footer: z.string().max(60).optional(),
    buttons: z
      .array(
        z
          .object({
            type: z.enum(['QUICK_REPLY', 'URL', 'COPY_CODE', 'PHONE_NUMBER']),
            text: z.string().trim().min(1).max(25),
            url: z.string().url().max(2000).startsWith('https://').optional(),
            phone: z.string().regex(PHONE).optional(),
            variable: z.string().max(60).optional(),
            // COPY_CODE: fixed code, when it does not come from a variable.
            value: z.string().trim().min(1).max(15).optional(),
            // QUICK_REPLY: fixed payload returned in the inbound button message.
            payload: z
              .string()
              .regex(/^[A-Za-z0-9_.:-]{1,64}$/)
              .optional(),
          })
          .strict()
          .refine((b) => b.type !== 'PHONE_NUMBER' || Boolean(b.phone), {
            message: 'phone is required for this button type',
            path: ['phone'],
          })
      )
      .max(10)
      .optional(),
    answers: answersContent.optional(),
    // Authentication templates imported from Meta: the OTP button type. Meta
    // presets their text, so they are not built in the editor.
    otp: z
      .object({ type: z.enum(['COPY_CODE', 'ONE_TAP', 'ZERO_TAP']) })
      .strict()
      .optional(),
  })
  .strict();

/**
 * WhatsApp AUTHENTICATION templates have Meta's preset body (only the
 * security recommendation can be switched), a footer with the code
 * expiry and one OTP button (copy code, one-tap or zero-tap; one-tap and
 * zero-tap need the Android app's package name and signature hash):
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/authentication-templates/authentication-templates
 * MessageGate does not build them in its editor (a free body is rejected
 * by Meta, and wrong app signatures break autofill); they are created in
 * WhatsApp Manager and imported by "Sync templates".
 *
 * @param {object} data
 * @returns {boolean}
 */
const isWhatsappAuth = (data) => data.channel === 'whatsapp' && data.category === 'AUTHENTICATION';

/**
 * Local content of an authentication template from Meta's template list.
 * Meta returns the OTP button as `type: OTP` with `otp_type`, or (after
 * creation) as a URL button whose link carries `otp_type`.
 *
 * @param {Array<object>} components
 * @returns {object|null} WhatsApp content, or null when it does not fit.
 */
function authContentFrom(components) {
  const find = (type) => components.find((c) => String(c?.type || '').toUpperCase() === type);
  const body = find('BODY');
  const footer = find('FOOTER');
  const button = (find('BUTTONS')?.buttons || [])[0] || {};
  let otpType = String(button.otp_type || '').toUpperCase();
  if (!otpType && typeof button.url === 'string') {
    try {
      otpType = String(new URL(button.url).searchParams.get('otp_type') || '').toUpperCase();
    } catch {
      otpType = '';
    }
  }
  const content = {
    body: String(body?.text || ''),
    ...(footer?.text ? { footer: String(footer.text).slice(0, 60) } : {}),
    ...(['COPY_CODE', 'ONE_TAP', 'ZERO_TAP'].includes(otpType) ? { otp: { type: otpType } } : {}),
  };
  const parsed = whatsappContent.safeParse(content);
  return parsed.success && engine.placeholders(parsed.data.body, 'positional').length === 1 ? parsed.data : null;
}

const smsContent = z
  .object({
    text: z.string().trim().min(1).max(1600),
    media: mediaContent.optional(),
    answers: answersContent.optional(),
  })
  .strict();

/**
 * Telegram: text plus optional inline keyboard (callback data, link or copy
 * button) or a poll with the options of `answers`.
 */
const telegramContent = z
  .object({
    text: z.string().trim().max(4096),
    buttons: z
      .array(
        z
          .object({
            type: z.enum(['URL', 'COPY']).optional(),
            title: z.string().trim().min(1).max(40),
            payload: z.string().regex(PAYLOAD).optional(),
            url: z.string().trim().max(2000).optional(),
            value: z.string().trim().min(1).max(256).optional(),
          })
          .strict()
          .superRefine((b, issue) => {
            const field = { URL: 'url', COPY: 'value' }[b.type] || 'payload';
            if (!b[field]) issue.addIssue({ code: 'custom', message: `${field} is required`, path: [field] });
          })
      )
      .max(20)
      .optional(),
    media: mediaContent.optional(),
    answers: answersContent.optional(),
    poll: z
      .object({ question: z.string().trim().min(1).max(300), multiple: z.boolean().default(false) })
      .strict()
      .optional(),
  })
  .strict()
  .refine((c) => Boolean(c.text || c.poll), { message: 'text is required', path: ['text'] })
  .refine((c) => !c.poll || (c.answers?.options.length || 0) >= 2, {
    message: 'a poll needs two answers',
    path: ['answers'],
  });

/**
 * Rich card actions (https://www.twilio.com/docs/content/twiliocard): up to 11
 * buttons; on a card with media the first 4 stand on the card, the others
 * below it as suggestions.
 */
const rcsContent = z
  .object({
    text: z.string().trim().min(1).max(1600),
    title: z.string().trim().min(1).max(200).optional(),
    mediaUrl: z.string().url().max(2000).startsWith('https://').optional(),
    buttons: z
      .array(
        z
          .object({
            type: z.enum(['URL', 'PHONE_NUMBER', 'QUICK_REPLY']),
            title: z.string().trim().min(1).max(25),
            url: z.string().url().max(2000).startsWith('https://').optional(),
            phone: z
              .string()
              .regex(/^\+\d{6,16}$/)
              .optional(),
            payload: z
              .string()
              .regex(/^[A-Za-z0-9_.:-]{1,64}$/)
              .optional(),
          })
          .strict()
          .refine((b) => (b.type === 'URL' ? Boolean(b.url) : b.type === 'PHONE_NUMBER' ? Boolean(b.phone) : true), {
            message: 'url or phone is required for this button type',
          })
          .refine((b) => b.type !== 'QUICK_REPLY' || b.title.length <= 20, { message: 'quick reply title ≤ 20' })
      )
      .max(11)
      .optional(),
    media: mediaContent.optional(),
    answers: answersContent.optional(),
    contentSid: z
      .string()
      .regex(/^HX[0-9a-f]{32}$/)
      .optional(),
    variableOrder: z.array(z.string().max(60)).max(50).optional(),
  })
  .strict();

/**
 * Whether an RCS template needs a Twilio Content template (title or buttons).
 *
 * @param {object} content
 * @returns {boolean}
 */
const needsContent = (content) => Boolean(content.title || content.buttons?.length);

/**
 * Initial approval status for a template.
 *
 * @param {string} channel
 * @param {object} content
 * @returns {string}
 */
const initialStatus = (channel, content) => {
  if (channel === 'whatsapp') return 'DRAFT';
  if (channel === 'rcs' && needsContent(content) && !content.contentSid) return 'DRAFT';
  return 'APPROVED';
};

const templateSchema = z
  .object({
    key: z.string().regex(KEY),
    channel: z.enum(['whatsapp', 'rcs', 'telegram', 'sms']),
    language: z.string().regex(LANGUAGE),
    name: z.string().trim().min(1).max(160),
    category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION']).default('UTILITY'),
    parameterFormat: z.enum(['named', 'positional']).default('named'),
    content: z.unknown(),
    variables: z.array(variableDef).max(50).default([]),
    accountId: z.string().max(32).nullable().optional(),
    isActive: z.boolean().default(true),
  })
  .strict();

/**
 * @param {import('./context').CoreContext} ctx
 * @param {{accounts: ReturnType<typeof import('./accounts').createAccounts>}} deps
 */
function createTemplates(ctx, deps) {
  /**
   * Uploads the header sample file of a media template to Meta (Resumable
   * Upload API) and returns the handle for `example.header_handle`.
   *
   * @param {object} account - Meta account row.
   * @param {object} header - `{ format, fileId }`.
   * @returns {Promise<string>}
   * @throws {MessageGateError} CONFIG_INVALID (no sample file or app id), PROVIDER_ERROR
   */
  async function sampleHandle(account, header) {
    if (!header.fileId) throw new MessageGateError('CONFIG_INVALID', undefined, { field: 'content.header.fileId' });
    const config = deps.accounts.configOf(account);
    const appId = config.appId || ctx.config.providers.meta.embeddedSignup?.appId;
    if (!appId) throw new MessageGateError('CONFIG_INVALID', undefined, { field: 'appId' });
    const wanted = { IMAGE: 'image', VIDEO: 'video', DOCUMENT: 'document' }[header.format];
    const sample = await deps.attachments.readSample(header.fileId, 16 * 1024 * 1024);
    if (deps.attachments.MIME[sample.mimeType].kind !== wanted) {
      throw new MessageGateError('ATTACHMENT_TYPE_MISMATCH', undefined, { field: 'content.header.fileId' });
    }
    const result = await ctx.adapter('meta').uploadSample({
      appId,
      accessToken: config.accessToken,
      bytes: sample.bytes,
      fileName: sample.filename,
      mimeType: sample.mimeType,
      settings: ctx.config.providers.meta,
      fetchImpl: ctx.fetchImpl,
    });
    if (!result.ok) throw new MessageGateError('PROVIDER_ERROR', undefined, { step: 'upload', reason: result.code });
    return result.handle;
  }

  /**
   * @param {object} row
   * @returns {object}
   */
  function toDto(row) {
    return {
      id: row.document_id,
      key: row.key,
      channel: row.channel,
      language: row.language,
      name: row.name,
      category: row.category,
      parameterFormat: row.parameter_format,
      content: parseJson(row.content, {}),
      variables: parseJson(row.variables, []),
      ...summary(row),
      providerTemplateId: row.provider_template_id || null,
      version: Number(row.version),
      isActive: Boolean(row.is_active),
      // Set when the template belongs to a cross-channel message.
      ...(row.composition_id ? { compositionId: row.composition_id } : {}),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  /**
   * Validates content and derives the variable list (keeping the caller's
   * labels, examples and limits for known names).
   *
   * @param {object} data
   * @param {{allVariables?: boolean}} [options] - Keep given variables that this channel does not use.
   * @returns {{content: object, variables: object[]}}
   */
  function normalise(data, { allVariables = false } = {}) {
    const contentSchema =
      data.channel === 'whatsapp'
        ? whatsappContent
        : data.channel === 'rcs'
          ? rcsContent
          : data.channel === 'telegram'
            ? telegramContent
            : smsContent;
    const content = contentSchema.safeParse(data.content);
    if (!content.success) {
      throw new MessageGateError('CONFIG_INVALID', undefined, {
        field: `content.${content.error.issues[0].path.join('.')}`.slice(0, 120),
      });
    }
    const draft = { channel: data.channel, parameterFormat: data.parameterFormat, content: content.data };
    const names = engine.templateVariables(draft);
    for (const button of content.data.buttons || []) {
      if (button.type === 'COPY_CODE' && button.variable && !names.includes(button.variable))
        names.push(button.variable);
    }
    const given = new Map((data.variables || []).map((v) => [v.name, v]));
    const variables = names.map((name) => variableDef.parse({ ...(given.get(name) || {}), name }));
    // A cross-channel message is sent with one set of variables. Every channel
    // asks for all of them: a value that only the SMS needs has to be missed
    // when the message is sent, not when the SMS is the last channel left.
    if (allVariables)
      for (const [name, def] of given) if (!names.includes(name)) variables.push(variableDef.parse(def));
    return { content: content.data, variables };
  }

  /**
   * Finds the authentication template of a key and language or creates it
   * from what the provider returned.
   *
   * @param {{key: string, language: string, content: object, accountId: number, providerId?: string, status?: string}} input -
   *   `providerId`, `status`: Meta's template id and status
   * @returns {Promise<{row: object|null, created: boolean}>} No row: another kind of template has this key, or the name does not fit.
   */
  async function ensureAuthentication({ key, language, content, accountId, providerId, status }) {
    const find = () => ctx.knex(T.templates).where({ channel: 'whatsapp', key, language }).first();
    const own = (row) => (row?.category === 'AUTHENTICATION' ? row : null);
    const existing = await find();
    if (existing) return { row: own(existing), created: false };
    if (!TEMPLATE_KEY.test(key) || !TEMPLATE_LANGUAGE.test(language)) return { row: null, created: false };
    const [code] = engine.placeholders(content.body, 'positional');
    const now = ctx.now();
    try {
      await ctx.knex(T.templates).insert({
        document_id: newId(),
        key,
        channel: 'whatsapp',
        language,
        name: key.slice(0, 160),
        category: 'AUTHENTICATION',
        parameter_format: 'positional',
        content: JSON.stringify(content),
        variables: JSON.stringify([variableDef.parse({ name: code, label: 'Code', maxLength: 15 })]),
        account_id: accountId,
        provider_template_id: providerId ?? null,
        approval_status: status ?? 'DRAFT',
        version: 1,
        is_active: true,
        created_at: now,
        updated_at: now,
      });
      return { row: await find(), created: true };
    } catch {
      return { row: own(await find()), created: false }; // a parallel sync imported it
    }
  }

  /**
   * Stores an authentication template that exists in Meta but not locally.
   *
   * @param {{id: string, name: string, language: string, status: string|null, components: Array<object>}} t
   * @param {object} account - Meta account row.
   * @returns {Promise<boolean>} Whether a template was created.
   */
  async function importAuth(t, account) {
    const content = authContentFrom(t.components);
    if (!content) return false;
    const { created } = await ensureAuthentication({
      key: t.name,
      language: t.language,
      content,
      accountId: account.id,
      providerId: t.id,
      status: t.status,
    });
    return created;
  }

  const api = {
    toDto,
    ensureAuthentication,

    /**
     * @param {{channel?: string, status?: string, search?: string}} [filters]
     * @param {Map<number, object>} [usage] - From `analytics.templateUsage`; adds `usage` to each template.
     * @returns {Promise<object[]>}
     */
    async list(filters = {}, usage) {
      const q = ctx.knex(T.templates).orderBy([{ column: 'channel' }, { column: 'key' }, { column: 'language' }]);
      if (filters.channel) q.where('channel', filters.channel);
      if (filters.search)
        // Key or name. "_" stays a one-character wildcard: escaping it needs
        // an ESCAPE clause that differs between databases, and it only widens the match.
        q.where((w) => {
          const term = String(filters.search).slice(0, 60).toLowerCase().replace(/[%\\]/g, '');
          w.whereRaw('LOWER(??) LIKE ?', ['key', `%${term}%`]).orWhereRaw('LOWER(??) LIKE ?', ['name', `%${term}%`]);
        });
      const unused = { sent: 0, replied: 0, lastUsedAt: null };
      const rows = (await q).map((row) => ({ dto: toDto(row), id: row.id }));
      // The status may come from several providers, so it is compared here.
      return rows
        .filter(({ dto }) => !filters.status || dto.approvalStatus === filters.status)
        .slice(0, 500)
        .map(({ dto, id }) => ({ ...dto, ...(usage ? { usage: usage.get(id) || unused } : {}) }));
    },

    /**
     * @param {string} documentId
     * @returns {Promise<object|null>}
     */
    async getRow(documentId) {
      return (await ctx.knex(T.templates).where('document_id', String(documentId).slice(0, 32)).first()) || null;
    },

    /**
     * Whether a WhatsApp authentication template uses this key, so the same
     * key on another channel carries the one-time code as well.
     *
     * @param {string} key
     * @returns {Promise<boolean>}
     */
    async isAuthenticationKey(key) {
      return Boolean(await ctx.knex(T.templates).where({ key, category: 'AUTHENTICATION' }).first('id'));
    },

    /**
     * Finds the active template for a channel; falls back to any language
     * when the requested one does not exist.
     *
     * @param {string} channel
     * @param {string} key
     * @param {string} [language]
     * @returns {Promise<object|null>}
     */
    async resolve(channel, key, language) {
      const rows = await ctx.knex(T.templates).where({ channel, key, is_active: true });
      if (!rows.length) return null;
      return (
        rows.find((r) => r.language === language) ||
        rows.find((r) => r.language.split('_')[0] === String(language || '').split('_')[0]) ||
        rows[0]
      );
    },

    /**
     * Checks a template without storing it.
     *
     * @param {object} input
     * @param {{allVariables?: boolean}} [options]
     * @returns {{data: object, content: object, variables: object[]}}
     * @throws {MessageGateError} CONFIG_INVALID
     */
    check(input, options) {
      const parsed = templateSchema.safeParse(input);
      if (!parsed.success) {
        throw new MessageGateError('CONFIG_INVALID', undefined, {
          field: String(parsed.error.issues[0].path[0] ?? ''),
        });
      }
      return { data: parsed.data, ...normalise(parsed.data, options) };
    },

    /**
     * @param {object} input
     * @param {{compositionId?: string}} [options] - The cross-channel message this template is compiled from.
     * @returns {Promise<object>} DTO
     */
    async create(input, { compositionId } = {}) {
      const parsed = templateSchema.safeParse(input);
      if (!parsed.success) {
        throw new MessageGateError('CONFIG_INVALID', undefined, {
          field: String(parsed.error.issues[0].path[0] ?? ''),
        });
      }
      const data = parsed.data;
      if (isWhatsappAuth(data)) throw new MessageGateError('AUTH_TEMPLATE_FROM_META', undefined, { field: 'category' });
      const { content, variables } = normalise(data, { allVariables: Boolean(compositionId) });
      const now = ctx.now();
      const row = {
        document_id: newId(),
        key: data.key,
        channel: data.channel,
        language: data.language,
        name: data.name,
        category: data.category,
        parameter_format: data.parameterFormat,
        content: JSON.stringify(content),
        variables: JSON.stringify(variables),
        approval_status: initialStatus(data.channel, content),
        version: 1,
        is_active: data.isActive,
        composition_id: compositionId ?? null,
        created_at: now,
        updated_at: now,
      };
      try {
        await ctx.knex(T.templates).insert(row);
      } catch {
        throw new MessageGateError('CONFIG_INVALID', 'A template with this key, channel and language exists', {
          field: 'key',
        });
      }
      return toDto(await api.getRow(row.document_id));
    },

    /**
     * Editing an approved WhatsApp template resets it to DRAFT at every
     * provider (Meta must review the new version).
     *
     * A template of a cross-channel message that is changed on its own
     * becomes independent: the message no longer overwrites it.
     *
     * @param {string} documentId
     * @param {object} patch
     * @param {{compositionId?: string}} [options] - Set by the cross-channel message itself.
     * @returns {Promise<object>}
     */
    async update(documentId, patch, { compositionId } = {}) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      const current = toDto(row);
      const merged = {
        key: current.key,
        channel: current.channel,
        language: current.language,
        name: patch.name ?? current.name,
        category: patch.category ?? current.category,
        parameterFormat: patch.parameterFormat ?? current.parameterFormat,
        content: patch.content ?? current.content,
        variables: patch.variables ?? current.variables,
        isActive: patch.isActive ?? current.isActive,
      };
      const parsed = templateSchema.safeParse(merged);
      if (!parsed.success) {
        throw new MessageGateError('CONFIG_INVALID', undefined, {
          field: String(parsed.error.issues[0].path[0] ?? ''),
        });
      }
      // Authentication templates come from Meta: only name and active state change.
      if (
        (isWhatsappAuth(parsed.data) || isWhatsappAuth(current)) &&
        (parsed.data.category !== current.category ||
          JSON.stringify(parsed.data.content) !== JSON.stringify(current.content) ||
          parsed.data.parameterFormat !== current.parameterFormat)
      ) {
        throw new MessageGateError('AUTH_TEMPLATE_FROM_META', undefined, { field: 'category' });
      }
      const normalised = normalise(parsed.data, { allVariables: Boolean(compositionId) });
      const { variables } = normalised;
      let { content } = normalised;
      // A changed RCS card no longer matches its Twilio Content template.
      if (row.channel === 'rcs' && current.content.contentSid) {
        const strip = (value) => {
          const copy = { ...value };
          delete copy.contentSid;
          delete copy.variableOrder;
          return copy;
        };
        const sameCard = JSON.stringify(reviewed(strip(content))) === JSON.stringify(reviewed(strip(current.content)));
        const manualSid = content.contentSid && content.contentSid !== current.content.contentSid;
        if (!manualSid) {
          content = sameCard
            ? {
                ...strip(content),
                contentSid: current.content.contentSid,
                ...(current.content.variableOrder ? { variableOrder: current.content.variableOrder } : {}),
              }
            : strip(content);
        }
      }
      const contentChanged =
        JSON.stringify(content) !== JSON.stringify(current.content) || parsed.data.category !== current.category;
      const needsReview =
        contentChanged &&
        (JSON.stringify(reviewed(content)) !== JSON.stringify(reviewed(current.content)) ||
          parsed.data.category !== current.category);
      await ctx
        .knex(T.templates)
        .where('id', row.id)
        .update({
          name: parsed.data.name,
          category: parsed.data.category,
          parameter_format: parsed.data.parameterFormat,
          content: JSON.stringify(content),
          variables: JSON.stringify(variables),
          is_active: parsed.data.isActive,
          version: contentChanged ? Number(row.version) + 1 : Number(row.version),
          approval_status:
            row.channel === 'whatsapp'
              ? needsReview
                ? 'DRAFT'
                : row.approval_status
              : initialStatus(row.channel, content),
          ...(needsReview ? { approvals: null } : {}),
          composition_id: compositionId ?? (contentChanged ? null : row.composition_id),
          updated_at: ctx.now(),
        });
      return toDto(await api.getRow(documentId));
    },

    /**
     * @param {string} documentId
     * @returns {Promise<void>}
     */
    async remove(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      await ctx.knex(T.templates).where('id', row.id).del();
    },

    /**
     * Renders a template with sample or given variables (admin preview).
     *
     * @param {string} documentId
     * @param {Record<string,string>} [variables]
     * @returns {Promise<{preview: string, payload: object, sms?: object}>}
     */
    async preview(documentId, variables) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      const dto = toDto(row);
      const sample = Object.fromEntries(
        dto.variables.map((v) => [v.name, variables?.[v.name] ?? v.example ?? `[${v.name}]`])
      );
      try {
        return engine.render(dto, sample);
      } catch (error) {
        throw new MessageGateError(error.code || 'INVALID_VARIABLE', undefined, error.details);
      }
    },

    /**
     * Renders the active template for a key, language and channel without
     * sending (programmatic tests, `POST /templates/render`).
     *
     * @param {string} key
     * @param {string|undefined} language
     * @param {Record<string, unknown>} variables
     * @param {string} channel
     * @returns {Promise<{templateId: string, key: string, language: string, channel: string, approvalStatus: string, preview: string, payload: object, sms?: object}>}
     * @throws {MessageGateError} UNKNOWN_TEMPLATE, MISSING_VARIABLE, INVALID_VARIABLE
     */
    async render(key, language, variables, channel) {
      const row = await api.resolve(channel, key, language);
      if (!row) throw new MessageGateError('UNKNOWN_TEMPLATE');
      const dto = toDto(row);
      let rendered;
      try {
        rendered = engine.render(dto, variables || {});
      } catch (error) {
        throw new MessageGateError(error.code || 'INVALID_VARIABLE', undefined, error.details);
      }
      return {
        templateId: dto.id,
        key: dto.key,
        language: dto.language,
        channel: dto.channel,
        approvalStatus: dto.approvalStatus,
        ...rendered,
      };
    },

    /**
     * Creates the Twilio Content template (twilio/card plus twilio/text for
     * devices without RCS) of an RCS rich card and stores its Content SID.
     * Named variables become Twilio's numbered variables in a stored order.
     *
     * @param {string} documentId
     * @param {string} accountDocumentId - Twilio account (RCS or SMS, same credentials).
     * @returns {Promise<object>} DTO
     * @throws {MessageGateError} NOT_FOUND, NO_ACCOUNT, PROVIDER_ERROR
     */
    async submitToTwilio(documentId, accountDocumentId) {
      const row = await api.getRow(documentId);
      if (!row || row.channel !== 'rcs') throw new MessageGateError('NOT_FOUND');
      const account = await deps.accounts.getRow(accountDocumentId);
      if (!account || account.provider !== 'twilio') throw new MessageGateError('NO_ACCOUNT');
      const dto = toDto(row);
      const c = dto.content;
      const order = engine.templateVariables({ ...dto, parameterFormat: dto.parameterFormat });
      const numbered = (text) => engine.fillRaw(text, dto.parameterFormat, (name) => `{{${order.indexOf(name) + 1}}}`);
      const sample = (name) => dto.variables.find((v) => v.name === name)?.example || 'Sample';
      const card = { body: numbered(c.text) };
      if (c.title) card.title = numbered(c.title);
      if (c.media) card.media = [(await deps.attachments.resolve({ fileId: c.media.fileId })).url];
      else if (c.mediaUrl) card.media = [c.mediaUrl];
      if (c.buttons?.length) {
        card.actions = c.buttons.map((b, i) =>
          b.type === 'URL'
            ? { type: 'URL', title: b.title, url: numbered(b.url) }
            : b.type === 'PHONE_NUMBER'
              ? { type: 'PHONE_NUMBER', title: b.title, phone: b.phone }
              : { type: 'QUICK_REPLY', title: b.title, id: b.payload || `btn_${i + 1}` }
        );
      }
      // Sent as SMS when the Twilio account falls back by itself: answers as numbers, like our own SMS.
      const text = engine.safeSlice(
        [c.title && numbered(c.title), numbered(c.text), c.answers && numberedAnswers(withPrompt(c.answers, dto))]
          .filter(Boolean)
          .join('\n\n'),
        1600
      );
      const result = await ctx.adapter('twilio').createContent({
        config: deps.accounts.configOf(account),
        content: {
          friendlyName: `${dto.key}_${dto.language}_v${dto.version}`.slice(0, 64),
          language: dto.language.split('_')[0],
          variables: Object.fromEntries(order.map((name, i) => [String(i + 1), sample(name)])),
          types: { 'twilio/card': card, 'twilio/text': { body: text } },
        },
        settings: ctx.config.providers.twilio,
        fetchImpl: ctx.fetchImpl,
      });
      if (!result.ok) throw new MessageGateError('PROVIDER_ERROR', undefined, { reason: result.code });
      await ctx
        .knex(T.templates)
        .where('id', row.id)
        .update({
          content: JSON.stringify({ ...c, contentSid: result.sid, variableOrder: order }),
          provider_template_id: result.sid,
          approval_status: 'APPROVED',
          updated_at: ctx.now(),
        });
      return toDto(await api.getRow(documentId));
    },

    /**
     * Builds Meta's component list (with required samples) and submits it.
     *
     * @param {string} documentId
     * @param {string} accountDocumentId
     * @returns {Promise<object>} DTO
     */
    async submitToMeta(documentId, accountDocumentId) {
      const row = await api.getRow(documentId);
      if (!row || row.channel !== 'whatsapp') throw new MessageGateError('NOT_FOUND');
      const account = await deps.accounts.getRow(accountDocumentId);
      if (!account || account.provider !== 'meta') throw new MessageGateError('NO_ACCOUNT');
      const dto = toDto(row);
      if (isWhatsappAuth(dto)) throw new MessageGateError('AUTH_TEMPLATE_FROM_META', undefined, { field: 'category' });
      const sample = (name) => dto.variables.find((v) => v.name === name)?.example || 'Sample';
      const format = dto.parameterFormat;
      const examples = (text) => engine.placeholders(text, format);
      const components = [];
      const c = dto.content;
      if (c.header) {
        const header = { type: 'HEADER', format: c.header.format };
        if (c.header.format === 'TEXT') {
          header.text = c.header.text;
          const names = examples(c.header.text);
          if (names.length) {
            header.example =
              format === 'named'
                ? { header_text_named_params: names.map((n) => ({ param_name: n, example: sample(n) })) }
                : { header_text: names.map(sample) };
          }
        }
        if (['IMAGE', 'DOCUMENT', 'VIDEO'].includes(c.header.format)) {
          header.example = { header_handle: [await sampleHandle(account, c.header)] };
        }
        components.push(header);
      }
      const bodyNames = examples(c.body);
      const body = { type: 'BODY', text: c.body };
      if (bodyNames.length) {
        body.example =
          format === 'named'
            ? { body_text_named_params: bodyNames.map((n) => ({ param_name: n, example: sample(n) })) }
            : { body_text: [bodyNames.map(sample)] };
      }
      components.push(body);
      if (c.footer) components.push({ type: 'FOOTER', text: c.footer });
      if (c.buttons?.length) {
        components.push({
          type: 'BUTTONS',
          buttons: c.buttons.map((b) => {
            if (b.type === 'URL') {
              const names = examples(b.url);
              return {
                type: 'URL',
                text: b.text,
                url: b.url,
                ...(names.length ? { example: [b.url.replace(/\{\{[^}]+\}\}/, sample(names[0]))] } : {}),
              };
            }
            if (b.type === 'COPY_CODE') return { type: 'COPY_CODE', example: b.value || sample(b.variable) };
            if (b.type === 'PHONE_NUMBER') return { type: 'PHONE_NUMBER', text: b.text, phone_number: b.phone };
            return { type: 'QUICK_REPLY', text: b.text };
          }),
        });
      }
      const adapter = ctx.adapter('meta');
      const result = await adapter.submitTemplate({
        config: deps.accounts.configOf(account),
        template: {
          name: dto.key,
          language: dto.language,
          category: dto.category,
          parameterFormat: format,
          components,
        },
        settings: ctx.config.providers.meta,
        fetchImpl: ctx.fetchImpl,
      });
      if (!result.ok) throw new MessageGateError('PROVIDER_ERROR', undefined, { reason: result.code });
      await ctx
        .knex(T.templates)
        .where('id', row.id)
        .update({
          provider_template_id: result.id,
          approval_status: result.status || 'PENDING',
          rejection_reason: null,
          updated_at: ctx.now(),
        });
      return toDto(await api.getRow(documentId));
    },

    /**
     * Applies Meta's template status (sync or webhook) by name and language.
     *
     * @param {{name: string, language: string, status: string, id?: string, reason?: string}} update
     * @returns {Promise<boolean>} Whether a template changed.
     */
    async applyProviderStatus(update) {
      const status = ctx.adapter('meta').TEMPLATE_STATUSES.includes(update.status) ? update.status : null;
      if (!status) return false;
      const q = ctx.knex(T.templates).where({ channel: 'whatsapp' });
      if (update.id)
        q.andWhere((w) =>
          w.where('provider_template_id', String(update.id)).orWhere({ key: update.name, language: update.language })
        );
      else q.andWhere({ key: update.name, language: update.language });
      const result = await q.update({
        approval_status: status,
        rejection_reason:
          status === 'REJECTED'
            ? String(update.reason || 'REJECTED')
                .replace(/[^A-Z0-9_]/gi, '_')
                .slice(0, 120)
            : null,
        ...(update.id ? { provider_template_id: String(update.id) } : {}),
        updated_at: ctx.now(),
      });
      const changed = Number(Array.isArray(result) ? result.length : result) > 0;
      if (changed)
        ctx.emit('messagegate.template.status-changed', {
          name: update.name,
          language: update.language,
          status,
          at: ctx.now(),
        });
      return changed;
    },

    /**
     * Applies a `message_template_status_update` webhook event. Statuses
     * are stored as they are; REINSTATED, UNARCHIVED and LOCKED carry no
     * status of their own, so the template is read again from Meta
     * (otherwise a reinstated template would stay PAUSED or DISABLED and an
     * unarchived one ARCHIVED). When that read fails, REINSTATED means
     * "can be sent again" (APPROVED); the other two keep the stored status
     * until the next sync.
     * https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/message_template_status_update
     *
     * @param {{name: string, language: string, status: string, id?: string, reason?: string, wabaId?: string}} update
     * @returns {Promise<boolean>} Whether a template changed.
     */
    async applyProviderEvent(update) {
      const adapter = ctx.adapter('meta');
      if (!adapter.TEMPLATE_REFRESH_EVENTS.includes(update.status)) return api.applyProviderStatus(update);
      const q = ctx.knex(T.templates).where({ channel: 'whatsapp' });
      if (update.id) q.andWhere('provider_template_id', String(update.id));
      else q.andWhere({ key: update.name, language: update.language });
      const row = await q.first();
      let account = row?.account_id ? await deps.accounts.getRowById(row.account_id) : null;
      if (!account || account.provider !== 'meta') {
        const candidates = (await deps.accounts.forChannel('whatsapp')).filter((a) => a.provider === 'meta');
        account =
          candidates.find((a) => update.wabaId && deps.accounts.configOf(a).wabaId === String(update.wabaId)) ||
          candidates[0] ||
          null;
      }
      const id = update.id || row?.provider_template_id;
      if (account && id) {
        const remote = await adapter
          .getTemplate({
            config: deps.accounts.configOf(account),
            id: String(id),
            settings: ctx.config.providers.meta,
            fetchImpl: ctx.fetchImpl,
          })
          .catch(() => ({ ok: false }));
        if (remote.ok && remote.template.status) {
          return api.applyProviderStatus({
            name: remote.template.name || update.name,
            language: remote.template.language || update.language,
            status: remote.template.status,
            id: remote.template.id,
          });
        }
        ctx.log.warn(`[magic-messagegate] template ${update.status} event: re-reading the template from Meta failed`);
      }
      if (update.status === 'REINSTATED') return api.applyProviderStatus({ ...update, status: 'APPROVED' });
      return false;
    },

    /**
     * Pulls every template of a Meta account and updates statuses.
     * AUTHENTICATION templates that exist only in Meta are imported (they
     * cannot be built in the editor, see isWhatsappAuth).
     *
     * @param {string} accountDocumentId
     * @returns {Promise<{updated: number, unknown: number, imported: number}>}
     */
    async syncFromMeta(accountDocumentId) {
      const account = await deps.accounts.getRow(accountDocumentId);
      if (!account || account.provider !== 'meta') throw new MessageGateError('NO_ACCOUNT');
      const remote = await ctx.adapter('meta').listTemplates({
        config: deps.accounts.configOf(account),
        settings: ctx.config.providers.meta,
        fetchImpl: ctx.fetchImpl,
      });
      let updated = 0;
      let unknown = 0;
      let imported = 0;
      for (const t of remote) {
        if (!t.status) {
          // A status this version does not know: keep the stored one.
          unknown += 1;
          continue;
        }
        if (t.category === 'AUTHENTICATION' && TEMPLATE_KEY.test(t.name) && TEMPLATE_LANGUAGE.test(t.language)) {
          if (await importAuth(t, account)) {
            imported += 1;
            continue;
          }
        }
        if (await api.applyProviderStatus({ name: t.name, language: t.language, status: t.status, id: t.id }))
          updated += 1;
        else unknown += 1;
      }
      return { updated, unknown, imported };
    },
  };
  return api;
}

module.exports = { createTemplates, templateSchema, needsContent };
