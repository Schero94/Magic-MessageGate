'use strict';

/**
 * Cross-channel messages: written once, sent in the native form of whatever
 * channel reaches the contact.
 *
 * A message is not a second kind of template. Saving it compiles one normal
 * template per selected channel (shared/compose.mjs), all with the same key,
 * so sending, approval, preview, log and analytics work as before: the
 * routing chain resolves the key per channel.
 *
 * A template that somebody edits on its own is detached (templates.update)
 * and is then left alone, until it is replaced on purpose.
 */
const { isDeepStrictEqual } = require('node:util');
const { z } = require('zod');
const { T } = require('../store/schema');
const { affected } = require('../store/coordination');
const { MessageGateError } = require('../utils/errors');
const { newId, parseJson } = require('./context');
const { summary } = require('./approvals');
const { compile, validateMessage, CHANNEL_ORDER, ANSWER_KINDS, ACTION_TYPES } = require('../shared/compose.mjs');

const text = (max) => z.string().max(max);
const optionalText = (max) =>
  text(max)
    .transform((value) => value.trim() || undefined)
    .optional();

const messageSchema = z
  .object({
    title: optionalText(60),
    text: text(1024)
      .transform((value) => value.trim())
      .default(''),
    // Own text for single channels, for example a shorter one for SMS.
    texts: z
      .object(Object.fromEntries(CHANNEL_ORDER.map((channel) => [channel, optionalText(1024)])))
      .strict()
      .optional(),
    footer: optionalText(60),
    media: z
      .object({ fileId: z.number().int().positive(), format: z.enum(['IMAGE', 'DOCUMENT', 'VIDEO']) })
      .strict()
      .optional(),
    answers: z
      .object({
        kind: z.enum(ANSWER_KINDS),
        question: optionalText(255),
        multiple: z.boolean().optional(),
        label: optionalText(20),
        prompt: optionalText(160),
        options: z
          .array(z.object({ title: text(20).trim().min(1), payload: text(64), description: optionalText(72) }).strict())
          .min(1)
          .max(10),
      })
      .strict()
      .optional(),
    actions: z
      .array(
        z
          .object({
            type: z.enum(ACTION_TYPES),
            title: text(20).trim().min(1),
            url: optionalText(1500),
            phone: optionalText(17),
            value: optionalText(256),
          })
          .strict()
      )
      .max(5)
      .optional(),
  })
  .strict();

const compositionSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,119}$/),
    language: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/),
    name: z.string().trim().min(1).max(160),
    // One-time codes have a fixed form at Meta and are not built here.
    category: z.enum(['MARKETING', 'UTILITY']).default('UTILITY'),
    message: messageSchema,
    // Labels, examples and limits; the names come from the text.
    variables: z.array(z.record(z.string(), z.unknown())).max(50).default([]),
    channels: z
      .array(z.enum(CHANNEL_ORDER))
      .min(1)
      .max(CHANNEL_ORDER.length)
      .refine((list) => new Set(list).size === list.length, { message: 'channels must be unique' })
      .transform((list) => CHANNEL_ORDER.filter((channel) => list.includes(channel))),
    isActive: z.boolean().default(true),
  })
  .strict();

/**
 * @param {import('./context').CoreContext} ctx
 * @param {{templates: object}} deps
 */
function createCompositions(ctx, deps) {
  /**
   * Validates the input and compiles it for every selected channel, so that
   * nothing is stored when one channel cannot carry the message.
   *
   * @param {object} input
   * @returns {{data: object, compiled: Map<string, object>, variables: object[]}}
   * @throws {MessageGateError} CONFIG_INVALID with `field` and, for a single channel, `channel`
   */
  function check(input) {
    const invalid = (details) => new MessageGateError('CONFIG_INVALID', undefined, details);
    const parsed = compositionSchema.safeParse(input);
    if (!parsed.success) throw invalid({ field: parsed.error.issues[0].path.join('.').slice(0, 120) });
    const { data } = parsed;
    const [problem] = Object.entries(validateMessage(data.message));
    if (problem) throw invalid({ field: `message.${problem[0]}`, reason: problem[1] });

    const used = new Map();
    const contents = data.channels.map((channel) => {
      const { content, tooLong } = compile(data.message, channel, { language: data.language });
      if (tooLong) throw invalid({ field: 'message.text', channel, reason: 'tooLong', ...tooLong });
      const template = {
        key: data.key,
        channel,
        language: data.language,
        name: data.name,
        category: data.category,
        parameterFormat: 'named',
        content,
        variables: data.variables,
        isActive: data.isActive,
      };
      try {
        for (const variable of deps.templates.check(template).variables)
          if (!used.has(variable.name)) used.set(variable.name, variable);
      } catch (error) {
        if (error?.code !== 'CONFIG_INVALID') throw error;
        throw invalid({ ...error.details, channel });
      }
      return [channel, template];
    });
    const variables = [...used.values()];
    // Every channel accepts all variables of the message, even those that
    // only another channel's text uses.
    return { data, variables, compiled: new Map(contents.map(([c, template]) => [c, { ...template, variables }])) };
  }

  /**
   * @param {{key: string, language: string}} entry
   * @param {import('knex').Knex} [db]
   * @returns {Promise<Map<string, object>>} Template rows by channel.
   */
  async function siblings({ key, language }, db = ctx.knex) {
    const rows = await db(T.templates).where({ key, language });
    return new Map(rows.map((row) => [row.channel, row]));
  }

  /**
   * Refuses to replace a one-time code template of Meta before anything is
   * stored, so that a message is saved completely or not at all.
   *
   * @param {{key: string, language: string}} entry
   * @param {string[]} replace
   * @returns {Promise<void>}
   * @throws {MessageGateError} AUTH_TEMPLATE_FROM_META
   */
  async function checkReplace(entry, replace) {
    if (!replace.length) return;
    const existing = await siblings(entry);
    const channel = replace.find((name) => existing.get(name)?.category === 'AUTHENTICATION');
    if (channel) throw new MessageGateError('AUTH_TEMPLATE_FROM_META', undefined, { field: 'channels', channel });
  }

  /**
   * @param {object} row
   * @param {Map<string, object>} rows - Template rows by channel.
   * @returns {object}
   */
  function toDto(row, rows) {
    const templates = {};
    for (const channel of CHANNEL_ORDER) {
      const template = rows.get(channel);
      templates[channel] = template
        ? {
            id: template.document_id,
            ...summary(template),
            isActive: Boolean(template.is_active),
            // false: edited on its own or older than the message; saving leaves it alone.
            linked: template.composition_id === row.document_id,
          }
        : null;
    }
    return {
      id: row.document_id,
      key: row.key,
      language: row.language,
      name: row.name,
      category: row.category,
      message: parseJson(row.message, {}),
      variables: parseJson(row.variables, []),
      channels: row.channels.split(','),
      templates,
      version: Number(row.version),
      isActive: Boolean(row.is_active),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  /**
   * Writes the templates of a message, in the transaction that saves the
   * message: a save that is interrupted leaves nothing behind.
   *
   * @param {import('knex').Knex.Transaction} db
   * @param {object} row - The message; before the change when it existed already.
   * @param {Map<string, object>} compiled - Templates by channel.
   * @param {string[]} replace - Channels whose independent template is overwritten.
   * @returns {Promise<void>}
   */
  async function sync(db, row, compiled, replace) {
    const own = { compositionId: row.document_id, db };
    const existing = await siblings(row, db);
    const before = row.is_active ? row.channels.split(',') : [];
    for (const channel of CHANNEL_ORDER) {
      const template = existing.get(channel);
      const linked = template?.composition_id === row.document_id;
      const wanted = compiled.get(channel);
      if (wanted && !template) await deps.templates.create(wanted, own);
      else if (wanted && (linked || replace.includes(channel))) {
        const { name, category, parameterFormat, content, variables } = wanted;
        // A channel that was switched off on its own stays off.
        const off = linked && before.includes(channel) && !template.is_active;
        await deps.templates.update(
          template.document_id,
          { name, category, parameterFormat, content, variables, isActive: wanted.isActive && !off },
          own
        );
      } else if (!wanted && linked && template.is_active)
        await deps.templates.update(template.document_id, { isActive: false }, own);
    }
  }

  /**
   * @param {object} input
   * @returns {{replace: string[], version: number|undefined, rest: object}}
   * @throws {MessageGateError} CONFIG_INVALID
   */
  function options(input) {
    const { replace = [], version, ...rest } = input && typeof input === 'object' ? input : {};
    if (!Array.isArray(replace) || !replace.every((channel) => CHANNEL_ORDER.includes(channel)))
      throw new MessageGateError('CONFIG_INVALID', undefined, { field: 'replace' });
    return {
      replace,
      version: Number.isInteger(version) ? version : undefined,
      rest,
    };
  }

  /** Fields the schema does not know, so that a typo is an error instead of being ignored. */
  const unknownOf = (input) =>
    Object.fromEntries(Object.entries(input).filter(([name]) => !(name in compositionSchema.shape)));

  /**
   * A stored message with changes. Key and language stay as they are:
   * messages in the log and the code of the app refer to them.
   *
   * @param {object} current - DTO.
   * @param {object} changes
   * @returns {object} Input for `check`.
   */
  const merged = (current, changes) => ({
    key: current.key,
    language: current.language,
    name: changes.name ?? current.name,
    category: changes.category ?? current.category,
    message: changes.message ?? current.message,
    variables: changes.variables ?? current.variables,
    channels: changes.channels ?? current.channels,
    isActive: changes.isActive ?? current.isActive,
  });

  /**
   * One attempt of `define`.
   *
   * @param {object} input
   * @param {boolean} overwrite
   * @returns {Promise<{change: 'created'|'updated'|'unchanged', template: object}>}
   * @throws {MessageGateError} CONFIG_INVALID, STATE_CHANGED
   */
  async function defineOnce(input, overwrite) {
    const { replace, rest } = options(input);
    const { key, language } = rest;
    const known = typeof key === 'string' && typeof language === 'string';
    const row = known ? await ctx.knex(T.compositions).where({ key, language }).first() : null;
    if (!row) return { change: 'created', template: await api.create({ ...rest, replace }) };
    const current = await api.get(row.document_id);
    if (!overwrite) return { change: 'unchanged', template: current };
    const { data, variables } = check({ ...merged(current, rest), ...unknownOf(rest) });
    const stored = ({ name, category, message, channels, isActive }, vars) =>
      JSON.parse(JSON.stringify({ name, category, message, channels, isActive, vars }));
    const complete = current.channels.every((channel) => {
      const template = current.templates[channel];
      return template && (template.linked || !replace.includes(channel));
    });
    if (complete && isDeepStrictEqual(stored(data, variables), stored(current, current.variables)))
      return { change: 'unchanged', template: current };
    const template = await api.update(current.id, { ...rest, replace, version: current.version });
    return { change: 'updated', template };
  }

  const api = {
    /**
     * @param {string} documentId
     * @returns {Promise<object|null>}
     */
    async getRow(documentId) {
      return (await ctx.knex(T.compositions).where('document_id', String(documentId).slice(0, 32)).first()) || null;
    },

    /**
     * @param {string} documentId
     * @returns {Promise<object>} DTO
     * @throws {MessageGateError} NOT_FOUND
     */
    async get(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      return toDto(row, await siblings(row));
    },

    /** @returns {Promise<object[]>} DTOs, by name. */
    async list() {
      const rows = await ctx.knex(T.compositions).orderBy(['name', 'language']).limit(500);
      const templates = rows.length
        ? await ctx.knex(T.templates).whereIn('key', [...new Set(rows.map((row) => row.key))])
        : [];
      return rows.map((row) =>
        toDto(
          row,
          new Map(templates.filter((t) => t.key === row.key && t.language === row.language).map((t) => [t.channel, t]))
        )
      );
    },

    /**
     * Stores a message and creates one template per channel. A template that
     * already exists under this key stays as it is unless `replace` names
     * its channel.
     *
     * @param {object} input - key, language, name, category, message, variables, channels, isActive, replace
     * @returns {Promise<object>} DTO
     * @throws {MessageGateError} CONFIG_INVALID
     */
    async create(input) {
      const { replace, rest } = options(input);
      const { data, compiled, variables } = check(rest);
      await checkReplace(data, replace);
      const now = ctx.now();
      const row = {
        document_id: newId(),
        key: data.key,
        language: data.language,
        name: data.name,
        category: data.category,
        message: JSON.stringify(data.message),
        variables: JSON.stringify(variables),
        channels: data.channels.join(','),
        version: 1,
        is_active: data.isActive,
        created_at: now,
        updated_at: now,
      };
      await ctx.knex.transaction(async (trx) => {
        try {
          await trx(T.compositions).insert(row);
        } catch {
          throw new MessageGateError('CONFIG_INVALID', 'A message with this key and language exists', {
            field: 'key',
            reason: 'exists',
          });
        }
        await sync(trx, row, compiled, replace);
      });
      return api.get(row.document_id);
    },

    /**
     * Creates the message with this key and language, or changes it where it
     * differs from the input. What the input leaves out stays as it is.
     *
     * @param {object} input - As in `create`.
     * @param {{overwrite?: boolean}} [settings] - `overwrite: false` never changes an existing message.
     * @returns {Promise<{change: 'created'|'updated'|'unchanged', template: object}>}
     * @throws {MessageGateError} CONFIG_INVALID, STATE_CHANGED
     */
    async define(input, { overwrite = true } = {}) {
      for (let i = 0; ; i += 1) {
        try {
          return await defineOnce(input, overwrite);
        } catch (error) {
          // Somebody saved or created the message between our read and our write.
          const meanwhile = error?.code === 'STATE_CHANGED' || error?.details?.reason === 'exists';
          if (!meanwhile || i >= 4) throw error;
        }
      }
    },

    /**
     * @param {string} documentId
     * @param {object} input - As in `create`, plus the `version` that was edited.
     * @returns {Promise<object>} DTO
     * @throws {MessageGateError} NOT_FOUND, CONFIG_INVALID, STATE_CHANGED (somebody else saved meanwhile)
     */
    async update(documentId, input) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      const { replace, version, rest } = options(input);
      const current = toDto(row, new Map());
      const { data, compiled, variables } = check(merged(current, rest));
      await checkReplace(row, replace);
      await ctx.knex.transaction(async (trx) => {
        const saved = await trx(T.compositions)
          .where({ id: row.id, version: version ?? row.version })
          .update({
            name: data.name,
            category: data.category,
            message: JSON.stringify(data.message),
            variables: JSON.stringify(variables),
            channels: data.channels.join(','),
            is_active: data.isActive,
            version: Number(row.version) + 1,
            updated_at: ctx.now(),
          });
        if (affected(saved) !== 1) throw new MessageGateError('STATE_CHANGED');
        await sync(trx, row, compiled, replace);
      });
      return api.get(documentId);
    },

    /**
     * Deletes a message and the templates that belong to it. Templates that
     * became independent stay.
     *
     * @param {string} documentId
     * @returns {Promise<void>}
     * @throws {MessageGateError} NOT_FOUND
     */
    async remove(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      await ctx.knex(T.templates).where('composition_id', row.document_id).del();
      await ctx.knex(T.compositions).where('id', row.id).del();
    },
  };
  return api;
}

module.exports = { createCompositions, messageSchema };
