'use strict';

/**
 * Contacts, consent, suppression and Telegram linking.
 *
 * Phone numbers and Telegram chat ids are stored encrypted and looked up by
 * a keyed hash, so the database never holds them in clear text and log lines
 * only carry a short hash prefix.
 */
const { T } = require('../store/schema');
const { affected } = require('../store/coordination');
const { seal, tryOpen, hashValue, randomToken } = require('../utils/crypto');
const { parsePhone } = require('../utils/phone');
const { MessageGateError } = require('../utils/errors');
const { newId } = require('./context');
const { openContent } = require('./message-content');

const PHONE = 'contact-phone';
const TELEGRAM = 'contact-telegram';
const WA_USER = 'contact-wa-user';
const WA_USERNAME = 'contact-wa-username';
const CHANNELS = ['whatsapp', 'rcs', 'telegram', 'sms'];
/**
 * A learned "not RCS capable" (Twilio 63036) is trusted for this long.
 * 63036 also means "switched off" or "no internet connection"
 * (https://www.twilio.com/docs/api/errors/63036), which pass, so the mark
 * is short; RCS is tried again after 72 hours.
 */
const RCS_NOT_CAPABLE_MS = 72 * 3_600_000;
/**
 * A learned "not reachable on WhatsApp" (error 131026) is trusted for this
 * long. 131026 has several causes that end (old app, unaccepted terms, a
 * number that joins WhatsApp later), so it must not block a number forever.
 */
const WA_UNREACHABLE_MS = 30 * 86_400_000;
/** Meta's customer service window: 24 hours after the user's last message. */
const WA_WINDOW_MS = 24 * 3_600_000;

/**
 * Business-scoped user ID: ISO 3166 alpha-2 country code, a period, an
 * optional `ENT.` (parent BSUID) and up to 128 alphanumeric characters.
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids
 */
const BSUID_RE = /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/;

/**
 * @param {unknown} value
 * @returns {string|null} The BSUID, or null when it is not one.
 */
const asBsuid = (value) => (typeof value === 'string' && BSUID_RE.test(value) ? value : null);

/**
 * @param {unknown} value
 * @returns {string|null} A WhatsApp username without control characters (max 64).
 */
const asUsername = (value) => {
  if (typeof value !== 'string') return null;
  const clean = [...value]
    .filter((ch) => ch.charCodeAt(0) > 31 && ch.charCodeAt(0) !== 127)
    .join('')
    .trim()
    .slice(0, 64);
  return clean || null;
};

/**
 * @param {import('./context').CoreContext} ctx
 */
function createContacts(ctx) {
  const phoneHash = (e164) => hashValue(e164, PHONE, ctx.encryptionKey);
  const chatHash = (chatId) => hashValue(String(chatId), TELEGRAM, ctx.encryptionKey);
  const waUserHash = (userId) => hashValue(String(userId), WA_USER, ctx.encryptionKey);

  /**
   * Short, non-identifying label of a WhatsApp user without a phone number:
   * `@username`, or the BSUID's country code with its last two characters.
   *
   * @param {object} row
   * @returns {string|null}
   */
  function waHandleOf(row) {
    const username = row?.wa_username_sealed ? tryOpen(row.wa_username_sealed, WA_USERNAME, ctx.encryptionKey) : null;
    if (username) return `@${username}`;
    const userId = row?.wa_user_sealed ? tryOpen(row.wa_user_sealed, WA_USER, ctx.encryptionKey) : null;
    return userId ? `${userId.slice(0, 3)}•••${userId.slice(-2)}` : null;
  }

  /**
   * @param {object} row
   * @param {object[]} [consents]
   * @param {object[]} [suppressions]
   * @returns {object}
   */
  function toDto(row, consents = [], suppressions = []) {
    const phone = row.phone_sealed ? tryOpen(row.phone_sealed, PHONE, ctx.encryptionKey) : null;
    return {
      id: row.document_id,
      phone,
      phoneMasked: phone ? `${phone.slice(0, 4)}•••${phone.slice(-2)}` : null,
      telegramLinked: Boolean(row.telegram_hash),
      userId: row.user_id ?? null,
      locale: row.locale || null,
      country: row.country || null,
      lineType: row.line_type || null,
      waHandle: waHandleOf(row),
      whatsapp: {
        reachability: row.wa_reachability,
        since: row.wa_reachability_at ? Number(row.wa_reachability_at) : null,
        userIdKnown: Boolean(row.wa_user_hash),
        lastInboundAt: row.wa_inbound_at ? Number(row.wa_inbound_at) : null,
        marketingStoppedAt: row.wa_marketing_stop_at ? Number(row.wa_marketing_stop_at) : null,
      },
      rcs: {
        capability: row.rcs_capability || 'unknown',
        since: row.rcs_capability_at ? Number(row.rcs_capability_at) : null,
      },
      line: {
        active: row.line_active === 'active' ? true : row.line_active === 'inactive' ? false : null,
        checkedAt: row.line_checked_at ? Number(row.line_checked_at) : null,
      },
      lastActivity: {
        inboundAt: row.last_inbound_at ? Number(row.last_inbound_at) : null,
        inboundChannel: row.last_inbound_channel || null,
        deliveredAt: row.last_delivered_at ? Number(row.last_delivered_at) : null,
        readAt: row.last_read_at ? Number(row.last_read_at) : null,
      },
      consent: Object.fromEntries(
        CHANNELS.map((channel) => {
          const c = consents.find((x) => x.channel === channel);
          return [
            channel,
            c
              ? { status: c.status, source: c.source, at: Number(c.granted_at || c.revoked_at || c.updated_at) }
              : { status: 'none' },
          ];
        })
      ),
      suppressions: suppressions.map((s) => ({
        channel: s.channel,
        reason: s.reason,
        until: s.until ? Number(s.until) : null,
      })),
      createdAt: Number(row.created_at),
    };
  }

  const api = {
    phoneHash,
    chatHash,
    waUserHash,
    waHandleOf,

    /**
     * Finds or creates a contact for a phone number (race-safe on the
     * unique hash).
     *
     * @param {string} input
     * @param {{country?: string, userId?: number, locale?: string}} [extra]
     * @returns {Promise<{row: object, e164: string, parsed: object}>}
     * @throws {MessageGateError} INVALID_PHONE
     */
    async upsertByPhone(input, extra = {}) {
      const parsed = parsePhone(input, extra.country || 'DE');
      if (!parsed.valid) throw new MessageGateError('INVALID_PHONE');
      const hash = phoneHash(parsed.e164);
      let row = await ctx.knex(T.contacts).where('phone_hash', hash).first();
      if (!row) {
        const now = ctx.now();
        try {
          await ctx.knex(T.contacts).insert({
            document_id: newId(),
            phone_hash: hash,
            phone_sealed: seal(parsed.e164, PHONE, ctx.encryptionKey),
            user_id: Number.isInteger(extra.userId) ? extra.userId : null,
            locale: extra.locale ? String(extra.locale).slice(0, 16) : null,
            country: parsed.country,
            wa_reachability: 'unknown',
            created_at: now,
            updated_at: now,
          });
        } catch {
          // A parallel request created it.
        }
        row = await ctx.knex(T.contacts).where('phone_hash', hash).first();
      } else if (Number.isInteger(extra.userId) && !row.user_id) {
        await ctx.knex(T.contacts).where('id', row.id).update({ user_id: extra.userId, updated_at: ctx.now() });
        row.user_id = extra.userId;
      }
      return { row, e164: parsed.e164, parsed };
    },

    /**
     * Finds or creates the contact of a WhatsApp user from a webhook. Since
     * April 2026 a user with a username may arrive without a phone number
     * (`from` and `wa_id` omitted); the business-scoped user ID (BSUID,
     * `from_user_id` / `contacts[].user_id`) is always present. The phone
     * number wins when both are known: the BSUID is attached to the phone
     * contact (and taken from a phone-less contact that held it before).
     *
     * @param {{phone?: string|null, userId?: string|null, username?: string|null, country?: string}} input
     * @returns {Promise<object|null>} Contact row, or null without a usable identifier.
     */
    async upsertByWhatsapp({ phone = null, userId = null, username = null, country = 'DE' } = {}) {
      const bsuid = asBsuid(userId);
      const name = asUsername(username);
      const parsed = phone ? parsePhone(String(phone).startsWith('+') ? phone : `+${phone}`, country) : null;
      const e164 = parsed?.valid ? parsed.e164 : null;
      if (!e164 && !bsuid) return null;
      const now = ctx.now();
      let row;
      if (e164) row = (await api.upsertByPhone(e164, { country })).row;
      else {
        row = (await ctx.knex(T.contacts).where('wa_user_hash', waUserHash(bsuid)).orderBy('id').first()) || null;
        if (!row) {
          try {
            await ctx.knex(T.contacts).insert({
              document_id: newId(),
              wa_user_hash: waUserHash(bsuid),
              wa_user_sealed: seal(bsuid, WA_USER, ctx.encryptionKey),
              wa_username_sealed: name ? seal(name, WA_USERNAME, ctx.encryptionKey) : null,
              country: bsuid.slice(0, 2),
              wa_reachability: 'unknown',
              created_at: now,
              updated_at: now,
            });
          } catch {
            // A parallel webhook created it.
          }
          return (await ctx.knex(T.contacts).where('wa_user_hash', waUserHash(bsuid)).orderBy('id').first()) || null;
        }
      }
      const update = {};
      if (bsuid && row.wa_user_hash !== waUserHash(bsuid)) {
        // One BSUID belongs to one contact: release it from an older,
        // phone-less contact before attaching it here.
        await ctx
          .knex(T.contacts)
          .where('wa_user_hash', waUserHash(bsuid))
          .whereNot('id', row.id)
          .update({ wa_user_hash: null, wa_user_sealed: null, updated_at: now });
        update.wa_user_hash = waUserHash(bsuid);
        update.wa_user_sealed = seal(bsuid, WA_USER, ctx.encryptionKey);
      }
      if (name) {
        const current = row.wa_username_sealed ? tryOpen(row.wa_username_sealed, WA_USERNAME, ctx.encryptionKey) : null;
        if (current !== name) update.wa_username_sealed = seal(name, WA_USERNAME, ctx.encryptionKey);
      }
      if (Object.keys(update).length) {
        await ctx
          .knex(T.contacts)
          .where('id', row.id)
          .update({ ...update, updated_at: now });
        Object.assign(row, update);
      }
      return row;
    },

    /**
     * Applies a WhatsApp `system` message: the user changed their phone
     * number (`user_changed_number`) or their BSUID (`user_changed_user_id`).
     * The contact is found by the previous BSUID or the sender's phone
     * number; a new phone number that already belongs to another contact is
     * not moved (the contacts stay separate).
     *
     * @param {{type: string, fromPhone?: string|null, previousUserId?: string|null, userId?: string|null, newPhone?: string|null, country?: string}} change
     * @returns {Promise<boolean>} Whether a contact was updated.
     */
    async applyWhatsappIdentityChange({ type, fromPhone, previousUserId, userId, newPhone, country = 'DE' }) {
      if (type !== 'user_changed_number' && type !== 'user_changed_user_id') return false;
      let row = null;
      const previous = asBsuid(previousUserId);
      if (previous) row = (await ctx.knex(T.contacts).where('wa_user_hash', waUserHash(previous)).first()) || null;
      if (!row && fromPhone) {
        const parsed = parsePhone(String(fromPhone).startsWith('+') ? fromPhone : `+${fromPhone}`, country);
        if (parsed.valid) row = await api.getRowByPhone(parsed.e164);
      }
      if (!row) return false;
      const now = ctx.now();
      const update = { updated_at: now };
      const bsuid = asBsuid(userId);
      if (bsuid) {
        await ctx
          .knex(T.contacts)
          .where('wa_user_hash', waUserHash(bsuid))
          .whereNot('id', row.id)
          .update({ wa_user_hash: null, wa_user_sealed: null, updated_at: now });
        update.wa_user_hash = waUserHash(bsuid);
        update.wa_user_sealed = seal(bsuid, WA_USER, ctx.encryptionKey);
      }
      if (type === 'user_changed_number' && newPhone) {
        const parsed = parsePhone(String(newPhone).startsWith('+') ? newPhone : `+${newPhone}`, country);
        if (parsed.valid) {
          const taken = await api.getRowByPhone(parsed.e164);
          if (!taken) {
            update.phone_hash = phoneHash(parsed.e164);
            update.phone_sealed = seal(parsed.e164, PHONE, ctx.encryptionKey);
            update.country = parsed.country;
            // Reachability and line checks were learned for the old number.
            update.wa_reachability = 'unknown';
            update.wa_reachability_at = now;
            update.line_active = null;
            update.line_checked_at = null;
          } else if (taken.id !== row.id) {
            ctx.log.info('[magic-messagegate] WhatsApp number change: the new number belongs to another contact');
          }
        }
      }
      await ctx.knex(T.contacts).where('id', row.id).update(update);
      return true;
    },

    /**
     * Decrypted BSUID of a contact (server side only).
     *
     * @param {object} row
     * @returns {string|null}
     */
    waUserIdOf(row) {
      return row?.wa_user_sealed ? tryOpen(row.wa_user_sealed, WA_USER, ctx.encryptionKey) : null;
    },

    /**
     * Records that the contact stopped (or resumed) WhatsApp marketing
     * messages: error 131050 or the `user_preferences` webhook.
     *
     * @param {number} contactId
     * @param {boolean} stopped
     * @param {number} [at]
     * @returns {Promise<void>}
     */
    async setWhatsappMarketing(contactId, stopped, at = ctx.now()) {
      await ctx
        .knex(T.contacts)
        .where('id', contactId)
        .update({ wa_marketing_stop_at: stopped ? at : null, updated_at: ctx.now() });
    },

    /**
     * Business numbers (account ids) whose 24-hour customer service window
     * is open for this contact, newest first. `legacy` is true when only the
     * account-less timestamp is known (upgrades from 1.3 and inbound
     * messages without a known account) and it is still inside 24 hours.
     *
     * @param {object} row - Contact row.
     * @returns {Promise<{accounts: number[], legacy: boolean, anyKnown: boolean}>}
     */
    async whatsappWindow(row) {
      const since = ctx.now() - WA_WINDOW_MS;
      const rows = row?.id
        ? await ctx.knex(T.waWindows).where('contact_id', row.id).orderBy('last_inbound_at', 'desc')
        : [];
      return {
        accounts: rows.filter((r) => Number(r.last_inbound_at) > since).map((r) => Number(r.account_id)),
        legacy: rows.length === 0 && Number(row?.wa_inbound_at || 0) > since,
        anyKnown: rows.length > 0,
        lastAccount: rows.length ? Number(rows[0].account_id) : null,
      };
    },

    /**
     * @param {number} userId
     * @returns {Promise<object|null>}
     */
    async byUser(userId) {
      return (await ctx.knex(T.contacts).where('user_id', userId).orderBy('id').first()) || null;
    },

    /**
     * @param {string} documentId
     * @returns {Promise<object|null>}
     */
    async getRow(documentId) {
      return (await ctx.knex(T.contacts).where('document_id', String(documentId).slice(0, 32)).first()) || null;
    },

    /**
     * Recipients for message lists. Full numbers only leave this call when the
     * caller checked that the user may read contacts.
     *
     * @param {number[]} ids - Internal contact ids.
     * @param {{revealPhone?: boolean}} [options]
     * @returns {Promise<Map<number, {id: string, phone?: string|null, phoneMasked: string|null, waHandle: string|null}>>}
     */
    async recipientsByIds(ids, { revealPhone = false } = {}) {
      const unique = [...new Set(ids.filter((v) => v != null))];
      const map = new Map();
      if (!unique.length) return map;
      const rows = await ctx
        .knex(T.contacts)
        .whereIn('id', unique)
        .select('id', 'document_id', 'phone_sealed', 'wa_user_sealed', 'wa_username_sealed');
      for (const row of rows) {
        const phone = row.phone_sealed ? tryOpen(row.phone_sealed, PHONE, ctx.encryptionKey) : null;
        map.set(row.id, {
          id: row.document_id,
          ...(revealPhone ? { phone } : {}),
          phoneMasked: phone ? `${phone.slice(0, 4)}•••${phone.slice(-2)}` : null,
          waHandle: phone ? null : waHandleOf(row),
        });
      }
      return map;
    },

    /**
     * Internal contact id for a phone number, or null.
     *
     * @param {string} phone
     * @param {string} country
     * @returns {Promise<number|null>}
     */
    async idByPhone(phone, country = 'DE') {
      const parsed = parsePhone(String(phone || ''), country);
      if (!parsed.valid) return null;
      const row = await ctx.knex(T.contacts).where('phone_hash', phoneHash(parsed.e164)).first('id');
      return row ? row.id : null;
    },

    /**
     * Contact for an E.164 number without creating one.
     *
     * @param {string} e164
     * @returns {Promise<object|null>}
     */
    async getRowByPhone(e164) {
      return (await ctx.knex(T.contacts).where('phone_hash', phoneHash(e164)).first()) || null;
    },

    async getRowById(id) {
      return (await ctx.knex(T.contacts).where('id', id).first()) || null;
    },

    /**
     * @param {object} row
     * @returns {Promise<object>}
     */
    async dto(row) {
      const consents = await ctx.knex(T.consents).where('contact_id', row.id);
      const suppressions = await ctx.knex(T.suppressions).where('contact_id', row.id);
      return toDto(row, consents, suppressions);
    },

    /**
     * Paginated list; search by exact phone number (hashed lookup).
     *
     * @param {{page?: number, pageSize?: number, phone?: string, country?: string}} query
     * @returns {Promise<{results: object[], pagination: object}>}
     */
    async list(query = {}) {
      const page = Math.max(1, Math.min(Number(query.page) || 1, 1000));
      const pageSize = Math.max(1, Math.min(Number(query.pageSize) || 25, 100));
      const q = ctx.knex(T.contacts);
      if (query.phone) {
        const parsed = parsePhone(String(query.phone), query.country || 'DE');
        q.where('phone_hash', parsed.valid ? phoneHash(parsed.e164) : '-');
      }
      const [{ total }] = await q.clone().count({ total: '*' });
      const rows = await q
        .orderBy('id', 'desc')
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      const ids = rows.map((r) => r.id);
      const consents = ids.length ? await ctx.knex(T.consents).whereIn('contact_id', ids) : [];
      const suppressions = ids.length ? await ctx.knex(T.suppressions).whereIn('contact_id', ids) : [];
      return {
        results: rows.map((r) =>
          toDto(
            r,
            consents.filter((c) => c.contact_id === r.id),
            suppressions.filter((s) => s.contact_id === r.id)
          )
        ),
        pagination: { page, pageSize, total: Number(total), pageCount: Math.ceil(Number(total) / pageSize) },
      };
    },

    /**
     * @param {number} contactId
     * @param {string} channel
     * @returns {Promise<'granted'|'revoked'|'pending'|'none'>}
     */
    async consentStatus(contactId, channel) {
      const row = await ctx.knex(T.consents).where({ contact_id: contactId, channel }).first('status');
      return row ? row.status : 'none';
    },

    /**
     * @param {number} contactId
     * @param {string} channel
     * @param {'granted'|'revoked'|'pending'} status
     * @param {string} source
     * @returns {Promise<void>}
     */
    async setConsent(contactId, channel, status, source) {
      if (!CHANNELS.includes(channel)) throw new MessageGateError('INVALID_REQUEST', undefined, { field: 'channel' });
      const now = ctx.now();
      const values = {
        status,
        source: String(source).slice(0, 24),
        granted_at: status === 'granted' ? now : null,
        revoked_at: status === 'revoked' ? now : null,
        updated_at: now,
      };
      const before = await ctx.knex(T.consents).where({ contact_id: contactId, channel }).first('status');
      // Twilio does not report when somebody allows marketing messages again.
      // A consent given anew ends the stop; repeating the old one does not.
      if (channel === 'whatsapp' && status === 'granted' && before?.status === 'revoked')
        await api.setWhatsappMarketing(contactId, false);
      const updated = await ctx.knex(T.consents).where({ contact_id: contactId, channel }).update(values);
      if (affected(updated) === 0) {
        try {
          await ctx.knex(T.consents).insert({ contact_id: contactId, channel, ...values });
        } catch {
          await ctx.knex(T.consents).where({ contact_id: contactId, channel }).update(values);
        }
      }
      if (status === 'revoked') ctx.emit('messagegate.contact.opted-out', { channel, at: now });
    },

    /**
     * @param {number} contactId
     * @param {string} channel
     * @returns {Promise<object|null>} Active suppression.
     */
    async suppression(contactId, channel) {
      const row = await ctx.knex(T.suppressions).where({ contact_id: contactId, channel }).first();
      if (!row) return null;
      if (row.until && Number(row.until) <= ctx.now()) return null;
      return row;
    },

    /**
     * @param {number} contactId
     * @param {string} channel
     * @param {string} reason
     * @param {number|null} [until]
     * @returns {Promise<void>}
     */
    async suppress(contactId, channel, reason, until = null) {
      const values = { reason: String(reason).slice(0, 32), until, created_at: ctx.now() };
      const updated = await ctx.knex(T.suppressions).where({ contact_id: contactId, channel }).update(values);
      if (affected(updated) === 0) {
        try {
          await ctx.knex(T.suppressions).insert({ contact_id: contactId, channel, ...values });
        } catch {
          // A parallel webhook suppressed it already.
        }
      }
    },

    /**
     * @param {number} contactId
     * @param {string} channel
     * @returns {Promise<void>}
     */
    async unsuppress(contactId, channel) {
      await ctx.knex(T.suppressions).where({ contact_id: contactId, channel }).del();
    },

    /**
     * Marks WhatsApp reachability (131026 → unreachable, delivery → ok).
     *
     * @param {number} contactId
     * @param {'ok'|'unreachable'} state
     * @returns {Promise<void>}
     */
    async setWhatsappReachability(contactId, state) {
      if (state === 'unreachable') {
        // Always refresh the time: the mark expires 30 days after the last 131026.
        const before = await ctx.knex(T.contacts).where('id', contactId).first('wa_reachability');
        await ctx
          .knex(T.contacts)
          .where('id', contactId)
          .update({ wa_reachability: state, wa_reachability_at: ctx.now(), updated_at: ctx.now() });
        if (before && before.wa_reachability !== 'unreachable')
          ctx.emit('messagegate.contact.unreachable', { channel: 'whatsapp', at: ctx.now() });
        return;
      }
      await ctx
        .knex(T.contacts)
        .where('id', contactId)
        .whereNot('wa_reachability', state)
        .update({ wa_reachability: state, wa_reachability_at: ctx.now(), updated_at: ctx.now() });
    },

    /**
     * Learned RCS capability (TWILIO_63036 → not_capable, RCS delivery → capable).
     *
     * @param {number} contactId
     * @param {'capable'|'not_capable'|'unknown'} state
     * @returns {Promise<void>}
     */
    async setRcsCapability(contactId, state) {
      await ctx
        .knex(T.contacts)
        .where('id', contactId)
        .update({ rcs_capability: state, rcs_capability_at: ctx.now(), updated_at: ctx.now() });
    },

    /**
     * Whether RCS should be skipped for this contact right now.
     *
     * @param {object} row
     * @returns {boolean}
     */
    rcsKnownNotCapable(row) {
      return (
        row?.rcs_capability === 'not_capable' && ctx.now() - Number(row.rcs_capability_at || 0) < RCS_NOT_CAPABLE_MS
      );
    },

    /**
     * Whether WhatsApp should be skipped because of a recent 131026. The
     * mark expires after 30 days and is cleared by an inbound WhatsApp
     * message or a delivery.
     *
     * @param {object} row
     * @returns {boolean}
     */
    waKnownUnreachable(row) {
      return (
        row?.wa_reachability === 'unreachable' && ctx.now() - Number(row.wa_reachability_at || 0) < WA_UNREACHABLE_MS
      );
    },

    /**
     * Stores the HLR result on the contact for the admin list.
     *
     * @param {string} hash - Phone hash.
     * @param {boolean|null} active
     * @param {number} at
     * @returns {Promise<void>}
     */
    async setLineActive(hash, active, at) {
      await ctx
        .knex(T.contacts)
        .where('phone_hash', hash)
        .update({
          line_active: active === true ? 'active' : active === false ? 'inactive' : 'unknown',
          line_checked_at: at,
        });
    },

    /**
     * Records activity. An inbound WhatsApp message also opens the 24-hour
     * window of the business number (account) it arrived on and clears a
     * learned "unreachable" mark.
     *
     * @param {number} contactId
     * @param {'inbound'|'delivered'|'read'} kind
     * @param {number} at
     * @param {string} [channel]
     * @param {number|null} [accountId] - Account the inbound message arrived on.
     * @returns {Promise<void>}
     */
    async touch(contactId, kind, at, channel, accountId = null) {
      const column =
        kind === 'inbound' ? 'last_inbound_at' : kind === 'delivered' ? 'last_delivered_at' : 'last_read_at';
      const update = { [column]: at, updated_at: ctx.now() };
      if (kind === 'inbound' && channel) update.last_inbound_channel = channel;
      await ctx
        .knex(T.contacts)
        .where('id', contactId)
        .andWhere((q) => q.whereNull(column).orWhere(column, '<', at))
        .update(update);
      if (kind !== 'inbound' || channel !== 'whatsapp') return;
      await ctx
        .knex(T.contacts)
        .where('id', contactId)
        .andWhere((q) => q.whereNull('wa_inbound_at').orWhere('wa_inbound_at', '<', at))
        .update({ wa_inbound_at: at });
      await api.setWhatsappReachability(contactId, 'ok');
      if (!Number.isInteger(Number(accountId)) || !accountId) return;
      const key = { contact_id: contactId, account_id: Number(accountId) };
      // Move the time forward only (webhooks arrive out of order, in parallel).
      const forward = () =>
        ctx.knex(T.waWindows).where(key).andWhere('last_inbound_at', '<', at).update({ last_inbound_at: at });
      if (affected(await forward()) === 0) {
        if (!(await ctx.knex(T.waWindows).where(key).first())) {
          try {
            await ctx.knex(T.waWindows).insert({ ...key, last_inbound_at: at });
          } catch {
            // A parallel webhook inserted it first.
          }
        }
        // A parallel webhook may have inserted an older time meanwhile.
        await forward();
      }
    },

    /**
     * Decrypted phone number of a contact (server side only).
     *
     * @param {object} row
     * @returns {string|null}
     */
    phoneOf(row) {
      return row?.phone_sealed ? tryOpen(row.phone_sealed, PHONE, ctx.encryptionKey) : null;
    },

    /**
     * Decrypted Telegram chat id.
     *
     * @param {object} row
     * @returns {string|null}
     */
    chatIdOf(row) {
      return row?.telegram_sealed ? tryOpen(row.telegram_sealed, TELEGRAM, ctx.encryptionKey) : null;
    },

    /**
     * @param {string} chatId
     * @returns {Promise<object|null>}
     */
    async byChatId(chatId) {
      return (await ctx.knex(T.contacts).where('telegram_hash', chatHash(chatId)).first()) || null;
    },

    /**
     * Creates a one-time Telegram link token for a contact.
     *
     * @param {number} contactId
     * @param {number} [ttlMs]
     * @returns {Promise<string>} Token for `t.me/<bot>?start=<token>`.
     */
    async createLinkToken(contactId, ttlMs = 30 * 60_000) {
      const token = randomToken(24);
      await ctx.knex(T.linkTokens).insert({
        token_hash: hashValue(token, 'telegram-link', ctx.encryptionKey),
        contact_id: contactId,
        expires_at: ctx.now() + ttlMs,
      });
      return token;
    },

    /**
     * Consumes a link token exactly once and binds the chat id.
     *
     * @param {string} token
     * @param {string} chatId
     * @returns {Promise<object|null>} The linked contact or null.
     */
    async consumeLinkToken(token, chatId) {
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(String(token))) return null;
      const tokenHash = hashValue(token, 'telegram-link', ctx.encryptionKey);
      const now = ctx.now();
      const won = await ctx
        .knex(T.linkTokens)
        .where({ token_hash: tokenHash })
        .whereNull('used_at')
        .andWhere('expires_at', '>', now)
        .update({ used_at: now });
      if (affected(won) !== 1) return null;
      const link = await ctx.knex(T.linkTokens).where('token_hash', tokenHash).first();
      const existing = await api.byChatId(chatId);
      if (existing && existing.id !== link.contact_id) {
        await ctx
          .knex(T.contacts)
          .where('id', existing.id)
          .update({ telegram_hash: null, telegram_sealed: null, updated_at: now });
      }
      await ctx
        .knex(T.contacts)
        .where('id', link.contact_id)
        .update({
          telegram_hash: chatHash(chatId),
          telegram_sealed: seal(String(chatId), TELEGRAM, ctx.encryptionKey),
          updated_at: now,
        });
      await api.setConsent(link.contact_id, 'telegram', 'granted', 'telegram-start');
      return api.getRowById(link.contact_id);
    },

    /**
     * GDPR export of one contact (decrypted, for the data subject).
     *
     * @param {string} documentId
     * @returns {Promise<object>}
     */
    async exportData(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      const messages = await ctx
        .knex(T.messages)
        .where('contact_id', row.id)
        .orderBy('id')
        .limit(10_000)
        .select(
          'document_id',
          'channel',
          'template_key',
          'status',
          'created_at',
          'sent_at',
          'delivered_at',
          'read_at',
          'failed_at',
          'content_sealed'
        );
      return {
        contact: await api.dto(row),
        messages: messages.map(({ content_sealed: sealed, ...message }) => ({
          ...message,
          ...openContent({ content_sealed: sealed }, ctx.encryptionKey),
        })),
      };
    },

    /**
     * GDPR erasure: removes the contact, consents, suppressions and all
     * message payloads; message rows keep only anonymous statistics.
     *
     * @param {string} documentId
     * @returns {Promise<void>}
     */
    async erase(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      await ctx.knex.transaction(async (trx) => {
        await trx(T.messages).where('contact_id', row.id).update({
          contact_id: null,
          payload_sealed: null,
          content_sealed: null,
          answers_sealed: null,
          advance_at: null,
          metadata: null,
        });
        await trx(T.consents).where('contact_id', row.id).del();
        await trx(T.suppressions).where('contact_id', row.id).del();
        await trx(T.linkTokens).where('contact_id', row.id).del();
        await trx(T.waWindows).where('contact_id', row.id).del();
        await trx(T.contacts).where('id', row.id).del();
      });
    },
  };
  return api;
}

module.exports = { createContacts, CHANNELS, BSUID_RE, WA_UNREACHABLE_MS };
