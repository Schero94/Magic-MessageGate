'use strict';

/**
 * Inbound messages: storage, the `messagegate.message.received` event, reply
 * context, inbound media downloads and access for app code.
 *
 * - Every webhook message is stored once: `provider_key` is unique, so only
 *   the process whose insert wins emits the event (exactly once across
 *   processes, also when a provider retries the webhook).
 * - Text, captions, button titles, locations and provider media references
 *   are sealed (AES-256-GCM, purpose `inbound-content`) like phone numbers.
 * - Media is downloaded by a worker job (claimed with a lease like the
 *   outbox), checked (size while streaming, MIME allow-list, magic bytes,
 *   optional scan hook), stripped of JPEG/PNG location metadata and stored in
 *   the Strapi media library, or not at all (`inboundMedia.storage: 'none'`).
 */
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { T } = require('../store/schema');
const { affected } = require('../store/coordination');
const { seal, tryOpen } = require('../utils/crypto');
const { MessageGateError } = require('../utils/errors');
const filetype = require('../utils/filetype');
const { newId } = require('./context');
const { openContent } = require('./message-content');

const CONTENT = 'inbound-content';
const MEDIA_REF = 'inbound-media-ref';
const KINDS = ['text', 'button', 'media', 'location', 'other'];
const MEDIA_RETRY_MS = [60_000, 300_000, 900_000, 3_600_000];
/** Provider clocks (whole seconds on WhatsApp and Telegram) may differ from ours. */
const CLOCK_SKEW_MS = 5_000;
/** How long a provider keeps inbound media retrievable (see adapters). */
const MEDIA_WINDOW_MS = { meta: 7 * 86_400_000, telegram: 86_400_000, twilio: 7 * 86_400_000, sandbox: 3_600_000 };

/**
 * @param {import('./context').CoreContext} ctx
 * @param {{settings: object, accounts: object, contacts: object, attachments: object}} deps
 */
function createInbound(ctx, deps) {
  /** @type {null|((file: {bytes: Buffer, mime: string, size: number, filename: string, inboundId: string}) => Promise<'clean'|'infected'>)} */
  let scanner = null;

  const open = (row) => tryOpen(row.content_sealed, CONTENT, ctx.encryptionKey, {}) || {};

  /**
   * @param {object} row
   * @param {{withContent?: boolean, contact?: object|null, replyTo?: string|null, account?: object|null, revealPhone?: boolean}} [extra]
   * @returns {object}
   */
  function toDto(row, { withContent = true, contact = null, replyTo = null, account, revealPhone = false } = {}) {
    const content = withContent ? open(row) : {};
    const phone = contact ? deps.contacts.phoneOf(contact) : null;
    const dto = {
      id: row.document_id,
      channel: row.channel,
      kind: row.kind,
      contactId: contact?.document_id ?? null,
      contact: contact
        ? {
            id: contact.document_id,
            ...(revealPhone ? { phone } : {}),
            phoneMasked: phone ? `${phone.slice(0, 4)}•••${phone.slice(-2)}` : null,
            waHandle: phone ? null : deps.contacts.waHandleOf(contact),
            userId: contact.user_id ?? null,
          }
        : null,
      replyTo,
      // Rows from before 1.5 do not say how they were linked.
      replyMatch: replyTo ? row.reply_match || null : null,
      ...(account === undefined ? {} : { account }),
      buttonPayload: row.button_payload || null,
      receivedAt: Number(row.received_at),
      processedAt: row.processed_at ? Number(row.processed_at) : null,
      seenAt: row.seen_at ? Number(row.seen_at) : null,
      media:
        row.media_status === 'none'
          ? null
          : {
              status: row.media_status,
              code: row.media_code || null,
              fileId: row.media_file_id ?? null,
              mime: row.media_mime || null,
              size: row.media_size ? Number(row.media_size) : null,
              filename: content.filename || null,
              caption: withContent ? content.caption || null : undefined,
              duration: content.duration ?? null,
            },
    };
    if (withContent) {
      dto.text = content.text ?? null;
      dto.buttonTitle = content.buttonTitle ?? null;
      dto.location = content.location ?? null;
    }
    return dto;
  }

  /**
   * @param {number|null} messageId
   * @returns {Promise<string|null>} Outbound message document id.
   */
  async function messageDocId(messageId) {
    if (!messageId) return null;
    const row = await ctx.knex(T.messages).where('id', messageId).first('document_id');
    return row?.document_id || null;
  }

  /**
   * Finds the outbound message an inbound one answers: the message the
   * provider names, else the last one sent to the contact on that channel
   * within the reply window. WhatsApp and Telegram chats belong to one
   * account, so there the guess stays on the account that got the answer.
   *
   * @param {object} input
   * @param {object|null} contact
   * @returns {Promise<{id: number, match: 'quoted'|'recent'}|null>}
   */
  async function replyTarget(input, contact) {
    if (input.replyProviderId) {
      const row = await ctx
        .knex(T.messages)
        .where('provider_message_id', String(input.replyProviderId).slice(0, 128))
        .first('id');
      if (row) return { id: row.id, match: 'quoted' };
    }
    if (input.replyMessageDocumentId) {
      const row = await ctx
        .knex(T.messages)
        .where('document_id', String(input.replyMessageDocumentId).slice(0, 32))
        .first('id');
      if (row) return { id: row.id, match: input.replyMatch || 'quoted' };
    }
    if (!contact) return null;
    const settings = await deps.settings.get();
    const since = input.at - settings.inbound.replyWindowHours * 3_600_000;
    const q = ctx
      .knex(T.messages)
      .where({ contact_id: contact.id, channel: input.channel })
      .whereNotNull('sent_at')
      .andWhere('sent_at', '>=', since)
      // A webhook may arrive late: do not link to a message sent after it.
      .andWhere('sent_at', '<=', input.at + CLOCK_SKEW_MS);
    if (input.account && ['whatsapp', 'telegram'].includes(input.channel)) q.andWhere('account_id', input.account.id);
    const row = await q.orderBy('sent_at', 'desc').orderBy('id', 'desc').first('id');
    return row ? { id: row.id, match: 'recent' } : null;
  }

  /**
   * An inbound message as part of a conversation.
   *
   * @param {object} dto - Result of `toDto`.
   * @returns {object}
   */
  const inboundItem = (dto) => ({
    direction: 'inbound',
    id: dto.id,
    channel: dto.channel,
    kind: dto.kind,
    text: dto.text,
    buttonPayload: dto.buttonPayload,
    buttonTitle: dto.buttonTitle,
    location: dto.location,
    media: dto.media,
    status: dto.processedAt ? 'processed' : 'received',
    replyTo: dto.replyTo,
    replyMatch: dto.replyMatch,
    at: dto.receivedAt,
  });

  /**
   * A sent message as part of a conversation. The text is the one kept for
   * the message log (settings `retention.storeText`). Text that is not kept,
   * such as a one-time code, is never read from the send payload.
   *
   * @param {object} m - Message row.
   * @returns {object}
   */
  const outboundItem = (m) => {
    const content = openContent(m, ctx.encryptionKey);
    return {
      direction: 'outbound',
      id: m.document_id,
      channel: m.channel,
      kind: m.template_key ? 'template' : content.attachment ? 'media' : 'text',
      templateKey: m.template_key || null,
      text: content.text,
      buttons: content.buttons,
      attachment: content.attachment,
      status: m.status,
      errorCode: m.error_code || null,
      replyTo: null,
      at: Number(m.created_at),
    };
  };

  /**
   * DTOs with contact, receiving account and the message each one answers.
   *
   * @param {object[]} rows
   * @param {{revealPhone?: boolean}} [options]
   * @returns {Promise<object[]>}
   */
  async function present(rows, { revealPhone = false } = {}) {
    const unique = (key) => [...new Set(rows.map((r) => r[key]).filter((v) => v != null))];
    const contactIds = unique('contact_id');
    const messageIds = unique('reply_to_message_id');
    const [contacts, messages, accounts] = await Promise.all([
      contactIds.length ? ctx.knex(T.contacts).whereIn('id', contactIds) : [],
      messageIds.length ? ctx.knex(T.messages).whereIn('id', messageIds) : [],
      deps.accounts.briefByIds(rows.map((r) => r.account_id)),
    ]);
    const contactById = new Map(contacts.map((c) => [c.id, c]));
    const messageById = new Map(messages.map((m) => [m.id, m]));
    return rows.map((row) => {
      const message = messageById.get(row.reply_to_message_id);
      return {
        ...toDto(row, {
          contact: contactById.get(row.contact_id) || null,
          account: accounts.get(row.account_id) || null,
          replyTo: message?.document_id || null,
          revealPhone,
        }),
        repliedMessage: message
          ? {
              id: message.document_id,
              templateKey: message.template_key || null,
              text: openContent(message, ctx.encryptionKey).text,
              status: message.status,
              createdAt: Number(message.created_at),
            }
          : null,
      };
    });
  }

  /**
   * @param {object} row
   * @param {object} values
   * @returns {Promise<boolean>}
   */
  async function fencedMedia(row, values) {
    const result = await ctx.knex(T.inbound).where({ id: row.id, media_lease: row.media_lease }).update(values);
    return affected(result) === 1;
  }

  /**
   * Ends a media job as failed (exactly once: fenced by the lease).
   *
   * @param {object} row
   * @param {string} code
   * @returns {Promise<void>}
   */
  async function mediaFailed(row, code) {
    const ok = await fencedMedia(row, {
      media_status: 'failed',
      media_code: code,
      media_lease: null,
      media_lease_until: null,
      media_ref_sealed: null,
    });
    if (ok) ctx.emit('messagegate.media.failed', { inboundId: row.document_id, code, at: ctx.now() });
  }

  /**
   * Downloads, checks and stores the media of one claimed inbound row.
   *
   * @param {object} row - claimed (media_lease set)
   * @returns {Promise<string>} resulting media status
   */
  async function processMedia(row) {
    const settings = await deps.settings.get();
    const now = ctx.now();
    const ref = tryOpen(row.media_ref_sealed, MEDIA_REF, ctx.encryptionKey);
    if (!ref) {
      await mediaFailed(row, 'MEDIA_EXPIRED');
      return 'failed';
    }
    if (Number(row.media_deadline) <= now) {
      await mediaFailed(row, 'MEDIA_EXPIRED');
      return 'failed';
    }
    const maxBytes = settings.inboundMedia.maxMb * 1024 * 1024;
    const declared = filetype.baseMime(ref.mime);
    if (declared && !settings.inboundMedia.allowedTypes.includes(declared)) {
      await mediaFailed(row, 'MEDIA_TYPE_BLOCKED');
      return 'failed';
    }
    if (Number(ref.size) > maxBytes) {
      await mediaFailed(row, 'MEDIA_TOO_LARGE');
      return 'failed';
    }
    let result;
    try {
      if (ref.provider === 'sandbox') {
        result = await ctx.adapter('telegram').downloadMedia({ ref, maxBytes });
        if (ctx.config.providers.mode !== 'sandbox') result = { ok: false, code: 'MEDIA_REF_INVALID' };
      } else {
        const account = row.account_id ? await deps.accounts.getRowById(row.account_id) : null;
        if (!account) {
          await mediaFailed(row, 'NO_ACCOUNT');
          return 'failed';
        }
        result = await ctx.adapter(account.provider).downloadMedia({
          config: deps.accounts.configOf(account),
          ref,
          maxBytes,
          settings: ctx.config.providers[account.provider] || {},
          fetchImpl: ctx.fetchImpl,
        });
      }
    } catch {
      result = { ok: false, code: 'MEDIA_FETCH_FAILED' };
    }
    const permanent = new Set(['MEDIA_TOO_LARGE', 'MEDIA_EXPIRED', 'MEDIA_HOST_REFUSED', 'MEDIA_REF_INVALID']);
    if (!result.ok) {
      const attempts = Number(row.media_attempts) + 1;
      const next = now + MEDIA_RETRY_MS[Math.min(attempts - 1, MEDIA_RETRY_MS.length - 1)];
      if (permanent.has(result.code) || attempts >= 5 || next >= Number(row.media_deadline)) {
        await mediaFailed(row, result.code || 'MEDIA_FETCH_FAILED');
        return 'failed';
      }
      await fencedMedia(row, {
        media_attempts: attempts,
        media_next_at: next,
        media_code: result.code,
        media_lease: null,
        media_lease_until: null,
      });
      return 'pending';
    }
    const mime = declared || filetype.baseMime(result.mime);
    if (!mime || !settings.inboundMedia.allowedTypes.includes(mime)) {
      await mediaFailed(row, 'MEDIA_TYPE_BLOCKED');
      return 'failed';
    }
    if (!filetype.matchesType(result.bytes, mime)) {
      await mediaFailed(row, 'MEDIA_TYPE_MISMATCH');
      return 'failed';
    }
    if (result.bytes.length > maxBytes) {
      await mediaFailed(row, 'MEDIA_TOO_LARGE');
      return 'failed';
    }
    const bytes = filetype.stripMetadata(result.bytes, mime);
    const filename = filetype.safeFilename(open(row).filename || `${row.channel}-${row.document_id}`, mime);
    if (scanner) {
      let verdict;
      try {
        verdict = await scanner({ bytes, mime, size: bytes.length, filename, inboundId: row.document_id });
      } catch {
        verdict = 'error';
      }
      if (verdict === 'infected') {
        await mediaFailed(row, 'MEDIA_INFECTED');
        return 'failed';
      }
      if (verdict !== 'clean') {
        // The file stays in quarantine (not stored) until the scanner answers.
        await fencedMedia(row, {
          media_status: 'quarantined',
          media_next_at: now + 300_000,
          media_lease: null,
          media_lease_until: null,
        });
        return 'quarantined';
      }
    }
    let fileId = null;
    if (settings.inboundMedia.storage === 'media-library') {
      if (!ctx.files?.store) {
        await mediaFailed(row, 'MEDIA_STORAGE_UNAVAILABLE');
        return 'failed';
      }
      try {
        fileId = await ctx.files.store({ bytes, mime, filename });
      } catch {
        await fencedMedia(row, {
          media_attempts: Number(row.media_attempts) + 1,
          media_next_at: now + 60_000,
          media_code: 'MEDIA_STORAGE_FAILED',
          media_lease: null,
          media_lease_until: null,
        });
        return 'pending';
      }
    }
    const ok = await fencedMedia(row, {
      media_status: 'ready',
      media_code: null,
      media_mime: mime,
      media_size: bytes.length,
      media_file_id: fileId,
      media_lease: null,
      media_lease_until: null,
      media_ref_sealed: null,
    });
    if (!ok) {
      // Lost the lease meanwhile: remove our copy, the other holder decides.
      if (fileId) await ctx.files.remove(fileId).catch(() => {});
      return 'lost';
    }
    ctx.emit('messagegate.media.ready', {
      inboundId: row.document_id,
      fileId,
      mime,
      size: bytes.length,
      at: ctx.now(),
    });
    return 'ready';
  }

  /**
   * Loads a ready media file from storage.
   *
   * @param {object} row
   * @returns {Promise<{bytes: Buffer, mime: string, size: number, filename: string, caption: string|null}>}
   */
  async function mediaBytes(row) {
    if (row.media_status === 'none') throw new MessageGateError('NOT_FOUND', 'This message has no media');
    if (row.media_status !== 'ready') {
      throw new MessageGateError('MEDIA_NOT_READY', undefined, { status: row.media_status, code: row.media_code });
    }
    if (!row.media_file_id) throw new MessageGateError('MEDIA_NOT_STORED');
    const bytes = await ctx.files.read(row.media_file_id, Number(row.media_size) + 1024);
    if (!bytes) throw new MessageGateError('MEDIA_NOT_STORED');
    const content = open(row);
    return {
      bytes,
      mime: row.media_mime,
      size: bytes.length,
      filename: filetype.safeFilename(content.filename || `${row.channel}-${row.document_id}`, row.media_mime),
      caption: content.caption || null,
    };
  }

  const api = {
    KINDS,
    toDto,

    /**
     * Stores one inbound message (deduplicated) and emits the event.
     *
     * @param {object} input
     * @param {string} input.provider - meta | telegram | twilio | seven | sandbox
     * @param {string} input.providerMessageId
     * @param {string} input.channel
     * @param {object|null} input.contact - contact row
     * @param {object|null} [input.account] - account row
     * @param {'text'|'button'|'media'|'location'|'other'} input.kind
     * @param {string} [input.text]
     * @param {string} [input.buttonPayload]
     * @param {string} [input.buttonTitle]
     * @param {{ref: object, mime?: string, filename?: string, caption?: string, size?: number, duration?: number}} [input.media]
     * @param {{latitude: number, longitude: number, name?: string, address?: string}} [input.location]
     * @param {string} [input.replyProviderId] - provider id of the outbound message this answers
     * @param {string} [input.replyMessageDocumentId] - our message id (sandbox)
     * @param {number} input.at
     * @returns {Promise<object|null>} The stored row, or null for a duplicate.
     */
    async record(input) {
      const now = ctx.now();
      const content = {};
      if (input.text) content.text = String(input.text).slice(0, 4096);
      if (input.buttonTitle) content.buttonTitle = String(input.buttonTitle).slice(0, 256);
      if (input.location) content.location = input.location;
      if (input.media?.caption) content.caption = String(input.media.caption).slice(0, 1024);
      if (input.media?.filename) content.filename = String(input.media.filename).slice(0, 200);
      if (Number.isFinite(Number(input.media?.duration))) content.duration = Number(input.media.duration);
      const settings = await deps.settings.get();
      const mediaStatus = input.media ? (settings.inboundMedia.storage === 'none' ? 'skipped' : 'pending') : 'none';
      const replyTo = await replyTarget(input, input.contact);
      const row = {
        document_id: newId(),
        provider_key: `${input.provider}:${input.providerMessageId}`.slice(0, 191),
        contact_id: input.contact?.id ?? null,
        account_id: input.account?.id ?? null,
        channel: input.channel,
        kind: KINDS.includes(input.kind) ? input.kind : 'other',
        content_sealed: Object.keys(content).length ? seal(content, CONTENT, ctx.encryptionKey) : null,
        button_payload: input.buttonPayload ? String(input.buttonPayload).slice(0, 256) : null,
        reply_to_message_id: replyTo?.id ?? null,
        reply_match: replyTo?.match ?? null,
        media_status: mediaStatus,
        media_ref_sealed:
          mediaStatus === 'pending'
            ? seal({ ...input.media.ref, mime: input.media.mime, size: input.media.size }, MEDIA_REF, ctx.encryptionKey)
            : null,
        media_mime: input.media?.mime ? filetype.baseMime(input.media.mime).slice(0, 120) : null,
        media_size: Number.isFinite(Number(input.media?.size)) ? Number(input.media.size) : null,
        media_attempts: 0,
        media_next_at: mediaStatus === 'pending' ? now : null,
        media_deadline: mediaStatus === 'pending' ? input.at + (MEDIA_WINDOW_MS[input.provider] || 86_400_000) : null,
        received_at: input.at,
        created_at: now,
      };
      try {
        await ctx.knex(T.inbound).insert(row);
      } catch {
        // Unique provider_key: another process (or a provider retry) stored it.
        return null;
      }
      const saved = await ctx.knex(T.inbound).where('document_id', row.document_id).first();
      ctx.emit('messagegate.message.received', {
        inboundId: saved.document_id,
        contactId: input.contact?.document_id ?? null,
        channel: saved.channel,
        replyTo: await messageDocId(replyTo?.id ?? null),
        ...(replyTo ? { replyMatch: replyTo.match } : {}),
        kind: saved.kind,
        ...(saved.button_payload ? { buttonPayload: saved.button_payload } : {}),
        ...(mediaStatus !== 'none' ? { media: { status: mediaStatus } } : {}),
        at: Number(saved.received_at),
      });
      return saved;
    },

    /**
     * @param {string} documentId
     * @returns {Promise<object|null>}
     */
    async getRow(documentId) {
      return (await ctx.knex(T.inbound).where('document_id', String(documentId).slice(0, 32)).first()) || null;
    },

    /**
     * One inbound message with decrypted text, masked phone and linked user.
     *
     * @param {string} documentId
     * @param {{revealPhone?: boolean}} [options]
     * @returns {Promise<object>}
     * @throws {MessageGateError} NOT_FOUND
     */
    async get(documentId, options) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      return (await present([row], options))[0];
    },

    /**
     * Inbound messages that answer one outbound message, oldest first.
     *
     * @param {number} messageId - Internal message id.
     * @param {{revealPhone?: boolean, limit?: number}} [options]
     * @returns {Promise<object[]>} Inbound DTOs.
     */
    async repliesTo(messageId, { revealPhone = false, limit = 100 } = {}) {
      const rows = await ctx
        .knex(T.inbound)
        .where('reply_to_message_id', messageId)
        .orderBy([{ column: 'received_at' }, { column: 'id' }])
        .limit(limit);
      return present(rows, { revealPhone });
    },

    /**
     * Text of the latest reply per message (exports). Falls back to the
     * tapped button, the caption or the location name.
     *
     * @param {number[]} messageIds
     * @returns {Promise<Map<number, string>>}
     */
    async lastReplies(messageIds) {
      const map = new Map();
      for (let i = 0; i < messageIds.length; i += 500) {
        const rows = await ctx
          .knex(T.inbound)
          .whereIn('reply_to_message_id', messageIds.slice(i, i + 500))
          .orderBy([{ column: 'received_at' }, { column: 'id' }])
          .select('reply_to_message_id', 'content_sealed', 'button_payload');
        for (const row of rows) {
          const content = open(row);
          const text = content.text || content.buttonTitle || row.button_payload || content.caption;
          map.set(row.reply_to_message_id, text || content.location?.name || content.filename || '');
        }
      }
      return map;
    },

    /**
     * Paginated list, newest first.
     *
     * @param {{page?: number, pageSize?: number, channel?: string, contactId?: string, kind?: string, processed?: boolean, unread?: boolean, from?: number, to?: number, phone?: string, country?: string, replyTo?: string}} [query]
     * @param {{revealPhone?: boolean}} [options]
     * @returns {Promise<{results: object[], pagination: object}>}
     */
    async list(query = {}, options) {
      const page = Math.max(1, Math.min(Number(query.page) || 1, 2000));
      const pageSize = Math.max(1, Math.min(Number(query.pageSize) || 25, 100));
      const q = ctx.knex(T.inbound);
      if (query.channel) q.where('channel', query.channel);
      if (query.kind) q.where('kind', query.kind);
      if (query.processed === true) q.whereNotNull('processed_at');
      if (query.processed === false) q.whereNull('processed_at');
      if (query.unread === true) q.whereNull('seen_at');
      if (query.from) q.where('received_at', '>=', Number(query.from));
      if (query.to) q.where('received_at', '<', Number(query.to));
      if (query.contactId) {
        const contact = await deps.contacts.getRow(query.contactId);
        q.where('contact_id', contact ? contact.id : -1);
      }
      if (query.phone) {
        const contactId = await deps.contacts.idByPhone(query.phone, query.country || ctx.config.defaultCountry);
        q.where('contact_id', contactId ?? -1);
      }
      if (query.replyTo) {
        const message = await ctx.knex(T.messages).where('document_id', query.replyTo).first('id');
        q.where('reply_to_message_id', message ? message.id : -1);
      }
      const [{ total }] = await q.clone().count({ total: '*' });
      const rows = await q
        .orderBy('id', 'desc')
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return {
        results: await present(rows, options),
        pagination: { page, pageSize, total: Number(total), pageCount: Math.ceil(Number(total) / pageSize) },
      };
    },

    /**
     * Counts inbound messages an admin has not opened yet.
     *
     * @returns {Promise<number>}
     */
    async unreadCount() {
      const [{ total }] = await ctx.knex(T.inbound).whereNull('seen_at').count({ total: '*' });
      return Number(total);
    },

    /**
     * Marks inbound messages of a contact as seen in the admin inbox.
     *
     * @param {number} contactId
     * @param {number} [upTo] - Newest `receivedAt` the admin got; a message that arrives meanwhile stays unread.
     * @returns {Promise<void>}
     */
    async markSeen(contactId, upTo = Number.MAX_SAFE_INTEGER) {
      await ctx
        .knex(T.inbound)
        .where('contact_id', contactId)
        .whereNull('seen_at')
        .andWhere('received_at', '<=', upTo)
        .update({ seen_at: ctx.now() });
    },

    /**
     * Contacts that wrote at least once, the latest activity first, with the
     * last message in either direction and the number of unread and open
     * (not processed) messages. Contacts that only received messages are in
     * the message log, not here.
     *
     * @param {{limit?: number, channel?: string, unread?: boolean, open?: boolean, phone?: string, country?: string}} [query] - `limit` 1 … 200, default 30.
     * @param {{revealPhone?: boolean}} [options] - Full phone numbers instead of masked ones.
     * @returns {Promise<{results: object[], hasMore: boolean}>}
     */
    async conversations(query = {}, { revealPhone = false } = {}) {
      const limit = Math.max(1, Math.min(Number(query.limit) || 30, 200));
      const received = ctx
        .knex(T.inbound)
        .whereNotNull('contact_id')
        .select('contact_id')
        .max({ last_in: 'received_at' })
        .select(
          ctx.knex.raw('SUM(CASE WHEN seen_at IS NULL THEN 1 ELSE 0 END) AS unread_count'),
          ctx.knex.raw('SUM(CASE WHEN processed_at IS NULL THEN 1 ELSE 0 END) AS open_count')
        )
        .groupBy('contact_id');
      // The filter picks conversations; the counts still cover all their messages.
      if (query.channel)
        received.whereIn(
          'contact_id',
          ctx.knex(T.inbound).where('channel', query.channel).whereNotNull('contact_id').select('contact_id')
        );
      if (query.phone) {
        const contactId = await deps.contacts.idByPhone(query.phone, query.country || ctx.config.defaultCountry);
        received.where('contact_id', contactId ?? -1);
      }
      const sent = ctx
        .knex(T.messages)
        .whereIn('contact_id', ctx.knex(T.inbound).whereNotNull('contact_id').select('contact_id'))
        .select('contact_id')
        .max({ last_out: 'created_at' })
        .groupBy('contact_id');
      const q = ctx.knex
        .from(received.as('i'))
        .leftJoin(sent.as('o'), 'o.contact_id', 'i.contact_id')
        .select('i.contact_id', 'i.last_in', 'i.unread_count', 'i.open_count', 'o.last_out')
        .orderByRaw('CASE WHEN o.last_out > i.last_in THEN o.last_out ELSE i.last_in END DESC')
        .orderBy('i.contact_id', 'desc')
        .limit(limit + 1);
      if (query.unread) q.where('i.unread_count', '>', 0);
      if (query.open) q.where('i.open_count', '>', 0);
      const found = await q;
      const page = found.slice(0, limit);
      const ids = page.map((r) => r.contact_id);
      if (!ids.length) return { results: [], hasMore: false };

      const newest = async (table, time, times) => {
        const rows = await ctx.knex(table).whereIn('contact_id', ids).whereIn(time, times).orderBy('id');
        // Later rows win, so two messages in the same millisecond show the newer one.
        return new Map(rows.map((row) => [`${row.contact_id}:${Number(row[time])}`, row]));
      };
      const [contacts, inbound, outbound] = await Promise.all([
        ctx.knex(T.contacts).whereIn('id', ids),
        newest(
          T.inbound,
          'received_at',
          page.map((r) => r.last_in)
        ),
        newest(
          T.messages,
          'created_at',
          page.map((r) => r.last_out).filter((v) => v != null)
        ),
      ]);
      const contactById = new Map(contacts.map((c) => [c.id, c]));
      const results = page.flatMap((r) => {
        const contact = contactById.get(r.contact_id);
        const newestIn = inbound.get(`${r.contact_id}:${Number(r.last_in)}`);
        // Erased or purged since the first query.
        if (!contact || !newestIn) return [];
        const dto = toDto(newestIn, { contact, revealPhone });
        const newestOut = outbound.get(`${r.contact_id}:${Number(r.last_out)}`);
        const last = newestOut && Number(r.last_out) > Number(r.last_in) ? outboundItem(newestOut) : inboundItem(dto);
        return {
          contactId: contact.document_id,
          contact: dto.contact,
          unread: Number(r.unread_count),
          open: Number(r.open_count),
          last: { ...last, text: last.text ? last.text.slice(0, 200) : null },
        };
      });
      return { results, hasMore: found.length > limit };
    },

    /**
     * Marks the messages of a conversation as processed, as an admin does
     * after answering it.
     *
     * @param {number} contactId - Internal contact id.
     * @param {number} upTo - Newest `receivedAt` the admin saw; later messages stay open.
     * @returns {Promise<{processed: number}>}
     */
    async markConversationProcessed(contactId, upTo) {
      const count = affected(
        await ctx
          .knex(T.inbound)
          .where('contact_id', contactId)
          .whereNull('processed_at')
          .andWhere('received_at', '<=', upTo)
          .update({ processed_at: ctx.now() })
      );
      return { processed: count };
    },

    /**
     * Id of the oldest message no admin has opened yet.
     *
     * @param {number} contactId - Internal contact id.
     * @returns {Promise<string|null>}
     */
    async firstUnseen(contactId) {
      const row = await ctx
        .knex(T.inbound)
        .where('contact_id', contactId)
        .whereNull('seen_at')
        .orderBy([{ column: 'received_at' }, { column: 'id' }])
        .first('document_id');
      return row?.document_id ?? null;
    },

    /**
     * What a chat has to know about messages that may not be on its page:
     * the newest one of the contact (an answer refers to it) and how many
     * are not processed.
     *
     * @param {number} contactId - Internal contact id.
     * @returns {Promise<{open: number, newestInbound: {id: string, channel: string, at: number}|null}>}
     */
    async conversationState(contactId) {
      const mine = () => ctx.knex(T.inbound).where('contact_id', contactId);
      const [{ total }] = await mine().whereNull('processed_at').count({ total: '*' });
      const row = await mine()
        .orderBy([
          { column: 'received_at', order: 'desc' },
          { column: 'id', order: 'desc' },
        ])
        .first('document_id', 'channel', 'received_at');
      return {
        open: Number(total),
        newestInbound: row ? { id: row.document_id, channel: row.channel, at: Number(row.received_at) } : null,
      };
    },

    /**
     * Marks a message as processed by app code (idempotent workers). Only
     * the first call sets the time; `alreadyProcessed` tells later callers.
     *
     * @param {string} documentId
     * @returns {Promise<{id: string, processedAt: number, alreadyProcessed: boolean}>}
     */
    async markProcessed(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      const now = ctx.now();
      const won = affected(
        await ctx.knex(T.inbound).where('id', row.id).whereNull('processed_at').update({ processed_at: now })
      );
      const fresh = await api.getRow(documentId);
      return { id: fresh.document_id, processedAt: Number(fresh.processed_at), alreadyProcessed: won !== 1 };
    },

    /**
     * Media of an inbound message for app code.
     *
     * @param {string} documentId
     * @param {{as?: 'buffer'|'stream'|'base64'}} [options]
     * @returns {Promise<{data: Buffer|import('stream').Readable|string, mime: string, size: number, filename: string, caption: string|null}>}
     * @throws {MessageGateError} NOT_FOUND, MEDIA_NOT_READY, MEDIA_NOT_STORED
     */
    async getMedia(documentId, { as = 'buffer' } = {}) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      const file = await mediaBytes(row);
      const data =
        as === 'base64' ? file.bytes.toString('base64') : as === 'stream' ? Readable.from(file.bytes) : file.bytes;
      return { data, mime: file.mime, size: file.size, filename: file.filename, caption: file.caption };
    },

    /**
     * A short-lived signed https URL for one inbound file (for services
     * that fetch files by URL). Anyone holding the URL can download the file
     * until it expires, so keep the TTL short.
     *
     * @param {string} documentId
     * @param {{ttlSeconds?: number}} [options] - 30 … 3600, default 300.
     * @returns {Promise<{url: string, expiresAt: number}>}
     */
    async createMediaUrl(documentId, { ttlSeconds = 300 } = {}) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      if (row.media_status !== 'ready' || !row.media_file_id) {
        throw new MessageGateError('MEDIA_NOT_READY', undefined, { status: row.media_status });
      }
      const ttl = Math.max(30, Math.min(Number(ttlSeconds) || 300, 3600));
      return deps.attachments.createRefLink({ source: 'inbound', inboundId: row.document_id }, ttl * 1000);
    },

    /** Bytes for the signed download route. */
    mediaForLink: async (documentId) => {
      const row = await api.getRow(documentId);
      return row ? mediaBytes(row) : null;
    },

    /**
     * Registers a virus scanner. Files stay quarantined (not stored) until
     * it answers 'clean'; 'infected' drops them with MEDIA_INFECTED.
     *
     * @param {(file: {bytes: Buffer, mime: string, size: number, filename: string, inboundId: string}) => Promise<'clean'|'infected'>} fn
     */
    onMediaScan(fn) {
      scanner = typeof fn === 'function' ? fn : null;
    },

    /**
     * Claims due media jobs (lease per row, safe across processes).
     *
     * @param {number} limit
     * @returns {Promise<object[]>}
     */
    async claimMedia(limit) {
      const now = ctx.now();
      const lease = crypto.randomBytes(16).toString('hex');
      const candidates = await ctx
        .knex(T.inbound)
        .whereIn('media_status', ['pending', 'quarantined'])
        .andWhere('media_next_at', '<=', now)
        .andWhere((q) => q.whereNull('media_lease_until').orWhere('media_lease_until', '<', now))
        .orderBy('id')
        .limit(limit)
        .select('id', 'media_lease');
      const won = [];
      for (const c of candidates) {
        const q = ctx.knex(T.inbound).where({ id: c.id });
        if (c.media_lease) q.andWhere('media_lease', c.media_lease);
        else q.whereNull('media_lease');
        const ok = affected(await q.update({ media_lease: lease, media_lease_until: now + 120_000 }));
        if (ok === 1) won.push(c.id);
      }
      if (!won.length) return [];
      return ctx.knex(T.inbound).whereIn('id', won).andWhere('media_lease', lease);
    },

    processMedia,

    /**
     * One media worker round.
     *
     * @returns {Promise<string[]>}
     */
    async mediaTick() {
      const rows = await api.claimMedia(5);
      const results = [];
      for (const row of rows) {
        try {
          results.push(await processMedia(row));
        } catch (error) {
          ctx.log.error(`[magic-messagegate] media job failed: ${error?.name || 'Error'}`);
          results.push('error');
        }
      }
      return results;
    },

    /**
     * The newest inbound and outbound messages of a contact in time order.
     *
     * Older pages: pass the `at` of the oldest item as `until`. Both limits
     * include their own millisecond, so that item comes back once more; drop
     * it by its id.
     *
     * @param {string|{inboundId: string}} ref - contact document id or `{ inboundId }`
     * @param {{limit?: number, since?: number, until?: number, includeMedia?: boolean}} [options] - `since` and `until` in epoch milliseconds, inclusive.
     * @returns {Promise<{contactId: string, items: object[], hasMore: boolean}>} `hasMore`: older messages exist in the range.
     */
    async history(ref, { limit = 50, since, until, includeMedia = true } = {}) {
      let contact;
      if (ref && typeof ref === 'object' && ref.inboundId) {
        const row = await api.getRow(ref.inboundId);
        if (!row?.contact_id) throw new MessageGateError('NOT_FOUND');
        contact = await deps.contacts.getRowById(row.contact_id);
      } else {
        contact = await deps.contacts.getRow(String(ref || ''));
      }
      if (!contact) throw new MessageGateError('NOT_FOUND');
      const max = Math.max(1, Math.min(Number(limit) || 50, 200));
      const range = [Number(since) || 0, Number(until) || Number.MAX_SAFE_INTEGER];
      const newest = (table, time) =>
        ctx
          .knex(table)
          .where('contact_id', contact.id)
          .whereBetween(time, range)
          .orderBy([
            { column: time, order: 'desc' },
            { column: 'id', order: 'desc' },
          ])
          .limit(max + 1);
      const inbound = await newest(T.inbound, 'received_at');
      const outbound = await newest(T.messages, 'created_at');
      // The answered message can be older than this page.
      const docIds = new Map(outbound.map((m) => [m.id, m.document_id]));
      const missing = [...new Set(inbound.map((r) => r.reply_to_message_id))].filter((id) => id && !docIds.has(id));
      if (missing.length)
        for (const m of await ctx.knex(T.messages).whereIn('id', missing).select('id', 'document_id'))
          docIds.set(m.id, m.document_id);
      const items = [
        ...inbound.toReversed().map((r) => {
          const item = inboundItem(toDto(r, { replyTo: docIds.get(r.reply_to_message_id) || null }));
          return includeMedia ? item : { ...item, media: undefined };
        }),
        ...outbound.toReversed().map(outboundItem),
      ].sort((a, b) => a.at - b.at);
      return { contactId: contact.document_id, items: items.slice(-max), hasMore: items.length > max };
    },

    /**
     * Removes inbound rows (and stored files) past the retention period.
     *
     * @param {number} retentionDays
     * @returns {Promise<number>}
     */
    async purge(retentionDays) {
      const cutoff = ctx.now() - retentionDays * 86_400_000;
      const rows = await ctx
        .knex(T.inbound)
        .where('received_at', '<', cutoff)
        .limit(2000)
        .select('id', 'media_file_id');
      return api.removeRows(rows);
    },

    /**
     * Deletes inbound rows and their media files.
     *
     * @param {Array<{id: number, media_file_id: number|null}>} rows
     * @returns {Promise<number>}
     */
    async removeRows(rows) {
      for (const row of rows) {
        if (row.media_file_id && ctx.files?.remove) await ctx.files.remove(row.media_file_id).catch(() => {});
      }
      if (!rows.length) return 0;
      return affected(
        await ctx
          .knex(T.inbound)
          .whereIn(
            'id',
            rows.map((r) => r.id)
          )
          .del()
      );
    },

    /**
     * GDPR: every inbound message of a contact, decrypted.
     *
     * @param {number} contactId
     * @returns {Promise<object[]>}
     */
    async exportFor(contactId) {
      const rows = await ctx.knex(T.inbound).where('contact_id', contactId).orderBy('id').limit(10_000);
      return rows.map((r) => toDto(r));
    },

    /**
     * GDPR: deletes every inbound message (and file) of a contact.
     *
     * @param {number} contactId
     * @returns {Promise<number>}
     */
    async eraseFor(contactId) {
      const rows = await ctx.knex(T.inbound).where('contact_id', contactId).select('id', 'media_file_id');
      return api.removeRows(rows);
    },
  };
  return api;
}

module.exports = { createInbound, CONTENT };
