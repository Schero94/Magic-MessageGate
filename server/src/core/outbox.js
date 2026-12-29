'use strict';

/**
 * Durable outbox with exactly-once dispatch across processes.
 *
 * Life of a message (status / phase):
 *   queued/queued ──claim──> queued/claimed ──dispatch──> queued/dispatching
 *     ├─ accepted  → sent/done ─webhook→ delivered → read      (failed possible after sent)
 *     ├─ held      → held/done (Meta template pacing) ─webhook→ sent/delivered/read, or failed (132015)
 *     ├─ transient → queued/queued with next_attempt_at (backoff) or failed when attempts/deadline are used up
 *     ├─ rejected  → failed/done (fallback to the next channel when eligible)
 *     └─ ambiguous → uncertain/done (never re-sent automatically; an admin decides)
 *   queued past not_after → expired;  discarded by an admin → discarded
 *
 * Claiming (same design as Magic Mail's outbox):
 * - PostgreSQL: UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED) RETURNING
 *   https://www.postgresql.org/docs/16/sql-select.html#SQL-FOR-UPDATE-SHARE
 * - MySQL 8: transaction + SELECT … FOR UPDATE SKIP LOCKED, then UPDATE.
 * - SQLite: one conditional UPDATE per candidate; the affected-row count
 *   decides the winner (SQLite serialises writers).
 * Every later state change is fenced by the lease token, so a process that
 * lost its lease can never overwrite the result of another one.
 *
 * Next channel: `advance_at` says when the next channel of the chain is due.
 * - A failed message sets it a little ahead and moves on at once; when the
 *   process dies in between, `advance()` of any process picks the row up.
 * - An accepted message sets it when the owner chose a time limit and the
 *   channel reports deliveries. A delivery, a read or an answer clears it.
 * - `uncertain` never sets it: nobody knows whether that message arrived, so
 *   another channel could deliver it twice.
 * The next message has an idempotency key made of this message and its
 * channel, so running a step twice still sends once.
 */
const crypto = require('crypto');
const { T } = require('../store/schema');
const { affected, acquireLease, hit } = require('../store/coordination');
const { seal, tryOpen, logRef, hashValue } = require('../utils/crypto');
const { MessageGateError } = require('../utils/errors');
const { newId, parseJson } = require('./context');
const { sealContent } = require('./message-content');
const { twilioKey } = require('./approvals');

const PAYLOAD = 'message-payload';
const ANSWERS = 'message-answers';
const TERMINAL = new Set(['delivered', 'read', 'failed', 'expired', 'discarded']);
/** Channels that report a delivery. Telegram and most SMS routes end the chain. */
const REPORTS_DELIVERY = new Set(['whatsapp', 'rcs']);
/** How long a process may take to queue the next channel before another one does it. */
const ADVANCE_LEASE_MS = 30_000;
/** Early delivery reports are applied within seconds; the rest belongs to other systems. */
const EARLY_KEEP_MS = 3_600_000;
const RANK = { queued: 0, uncertain: 1, held: 2, sent: 3, delivered: 4, read: 5 };
/** Default per-account send rate when the account sets none (Telegram: ~30 messages per second per bot). */
const DEFAULT_PER_SECOND = Object.freeze({ telegram: 30 });
/** Telegram: "avoid sending more than one message per second" to a single chat. */
const TELEGRAM_PER_CHAT_PER_SECOND = 1;

/**
 * @param {import('./context').CoreContext} ctx
 * @param {{accounts: object, contacts: object, windowContents: object}} deps
 */
function createOutbox(ctx, deps) {
  /**
   * Called with the row that needs its next channel. Resolves to what took
   * over, to `{ code, skipped }` without an id when no channel could, or to
   * null when there was nothing to try.
   */
  let onFailure = async () => null;
  let onTemplateRefused = async () => {};
  let stopped = false;

  const token = () => crypto.randomBytes(16).toString('hex');

  /**
   * @param {number} messageId
   * @param {string} type
   * @param {string|null} [code]
   * @param {number} [at]
   * @param {*} [trx]
   */
  async function event(messageId, type, code = null, at = ctx.now(), trx = ctx.knex) {
    await trx(T.events).insert({ message_id: messageId, type, code: code ? String(code).slice(0, 64) : null, at });
  }

  /**
   * @param {object} row
   * @param {string} status
   * @param {string|null} [code]
   */
  function emit(row, status, code = null) {
    ctx.emit(`messagegate.message.${status}`, {
      messageId: row.document_id,
      channel: row.channel,
      templateKey: row.template_key || null,
      status,
      code: code || undefined,
      at: ctx.now(),
    });
  }

  /**
   * @param {object} row
   * @returns {object} Admin DTO (no payload, no phone number).
   */
  function toDto(row) {
    return {
      id: row.document_id,
      status: row.status,
      phase: row.phase,
      channel: row.channel,
      accountId: row.account_id ?? null,
      templateKey: row.template_key || null,
      contactId: row.contact_id ?? null,
      attempts: Number(row.attempts),
      maxAttempts: Number(row.max_attempts),
      nextAttemptAt: Number(row.next_attempt_at),
      notAfter: Number(row.not_after),
      providerMessageId: row.provider_message_id || null,
      errorCode: row.error_code || null,
      errorHistory: parseJson(row.error_history, []),
      fallbackOf: row.fallback_of ?? null,
      // Channels passed over for this message, with the reason.
      skipped: parseJson(row.skipped, []),
      // When the next channel takes over if no delivery is reported.
      nextChannelAt: row.advance_at && ['sent', 'held'].includes(row.status) ? Number(row.advance_at) : null,
      source: row.source,
      transactional: Boolean(row.transactional),
      costCategory: row.cost_category || null,
      metadata: parseJson(row.metadata, null),
      hasPayload: Boolean(row.payload_sealed),
      sentAt: row.sent_at ? Number(row.sent_at) : null,
      deliveredAt: row.delivered_at ? Number(row.delivered_at) : null,
      readAt: row.read_at ? Number(row.read_at) : null,
      failedAt: row.failed_at ? Number(row.failed_at) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  /**
   * Backoff with jitter for retry number `n` (1-based).
   *
   * @param {number} n
   * @param {number|null} retryAfterMs
   * @returns {number}
   */
  function delayFor(n, retryAfterMs) {
    const delays = ctx.config.retry.delaysMs;
    const base = delays[Math.min(n - 1, delays.length - 1)];
    const jitter = ctx.config.retry.jitter;
    const value = Math.round(base * (1 - jitter + ctx.random() * 2 * jitter));
    return Math.max(value, retryAfterMs || 0);
  }

  /**
   * Claims due messages for this process.
   *
   * @param {number} limit
   * @returns {Promise<object[]>} Claimed rows (with lease_token set).
   */
  async function claim(limit) {
    const now = ctx.now();
    const leaseToken = token();
    const leaseUntil = now + ctx.config.worker.leaseMs;
    const values = {
      phase: 'claimed',
      lease_token: leaseToken,
      lease_until: leaseUntil,
      claimed_by: ctx.nodeId.slice(0, 64),
      updated_at: now,
    };
    const due = (q) =>
      q
        .from(T.messages)
        .where({ status: 'queued', phase: 'queued' })
        .andWhere('next_attempt_at', '<=', now)
        .orderBy([{ column: 'priority' }, { column: 'next_attempt_at' }, { column: 'id' }])
        .limit(limit);

    if (ctx.dialect === 'postgres') {
      return ctx
        .knex(T.messages)
        .whereIn('id', (sub) => due(sub.select('id')).forUpdate().skipLocked())
        .update(values)
        .returning('*');
    }
    if (ctx.dialect === 'mysql') {
      return ctx.knex.transaction(async (trx) => {
        const ids = (await due(trx.select('id')).forUpdate().skipLocked()).map((r) => r.id);
        if (!ids.length) return [];
        await trx(T.messages).whereIn('id', ids).update(values);
        return trx(T.messages).whereIn('id', ids).andWhere('lease_token', leaseToken);
      });
    }
    const candidates = (await due(ctx.knex.select('id'))).map((r) => r.id);
    const won = [];
    for (const id of candidates) {
      const result = await ctx.knex(T.messages).where({ id, status: 'queued', phase: 'queued' }).update(values);
      if (affected(result) === 1) won.push(id);
    }
    if (!won.length) return [];
    return ctx.knex(T.messages).whereIn('id', won).andWhere('lease_token', leaseToken);
  }

  /**
   * Fenced update: only applies while this process still holds the lease.
   *
   * @param {object} row
   * @param {object} values
   * @returns {Promise<boolean>}
   */
  async function fenced(row, values) {
    const result = await ctx
      .knex(T.messages)
      .where({ id: row.id, lease_token: row.lease_token })
      .update({ ...values, updated_at: ctx.now() });
    return affected(result) === 1;
  }

  /**
   * @param {object} row
   * @param {string} code
   * @returns {string}
   */
  function pushHistory(row, code) {
    const history = parseJson(row.error_history, []);
    history.push({ at: ctx.now(), code: String(code).slice(0, 64), attempt: Number(row.attempts) });
    return JSON.stringify(history.slice(-10));
  }

  /**
   * Picks the accounts to try for a message.
   *
   * @param {object} row
   * @returns {Promise<object[]>}
   */
  async function accountsFor(row) {
    if (row.account_id) {
      const pinned = await deps.accounts.getRowById(row.account_id);
      return pinned && pinned.is_active ? [pinned] : [];
    }
    return deps.accounts.forChannel(row.channel);
  }

  /**
   * @param {object} row
   * @param {object} account
   * @param {object} payload
   * @returns {string|null} Why this account cannot send the message.
   */
  const refusal = (row, account, payload) =>
    row.channel === 'whatsapp'
      ? (ctx.adapter(account.provider).refuses?.(deps.accounts.configOf(account), payload) ?? null)
      : null;

  /**
   * Sends buttons, a link or a list through Twilio, which needs a Content
   * resource for them. One that was deleted at Twilio is made again once.
   *
   * @param {object} config
   * @param {object} payload
   * @param {(payload: object) => Promise<object>} send
   * @returns {Promise<object>} Send result.
   */
  async function sendWindowContent(config, payload, send) {
    let result = null;
    for (let i = 0; i < 2; i += 1) {
      const prepared = await deps.windowContents.prepare(config, payload);
      if (prepared.failed) return prepared.failed;
      result = await send(prepared.payload);
      if (result.code !== 'TWILIO_21655') break;
      await deps.windowContents.forget(config, prepared.shape, prepared.payload.contentSid);
    }
    return result;
  }

  /** @param {object} row @returns {boolean} The chain has another channel. */
  const hasNext = (row) => parseJson(row.chain, []).length > 0 && !row.advanced_at;

  /**
   * All messages that took over for a row, in order (RCS → WhatsApp → SMS).
   *
   * @param {object} row
   * @returns {Promise<object[]>} At most one per channel.
   */
  async function successors(row) {
    const list = [];
    for (let next = row; next && list.length < 5;) {
      next = await api.fallbackFor(next.id);
      if (next) list.push(next);
    }
    return list;
  }

  /**
   * Whether another channel carries the message now, so that sending this
   * one again could reach the contact twice.
   *
   * @param {object} row
   * @param {object[]} later - From `successors`.
   * @returns {boolean} Also true when Magic Mail took over at the end, which leaves no message here.
   */
  const takenOver = (row, later) =>
    later.some((next) => !['failed', 'expired', 'discarded'].includes(next.status)) ||
    Boolean((later.at(-1) || row).advanced_at);

  /**
   * Hands a message to the next channel and records that this happened, or
   * why none of the remaining channels could take over.
   *
   * @param {object} row
   * @param {string} code - Why: the error, or NOT_DELIVERED_IN_TIME.
   * @returns {Promise<void>}
   */
  async function next(row, code) {
    const result = await onFailure(row, code);
    if (!hasNext(row)) return;
    const values = { advance_at: null };
    if (result?.channel) values.advanced_at = ctx.now();
    if (result?.skipped?.length) values.skipped = JSON.stringify([...parseJson(row.skipped, []), ...result.skipped]);
    await ctx.knex(T.messages).where('id', row.id).update(values);
    if (result && !result.channel) await event(row.id, 'no-next-channel', result.code);
  }

  /**
   * Applies delivery reports that were faster than the answer to the send
   * request (the row had no provider id yet).
   *
   * @param {string|null} providerMessageId
   * @returns {Promise<void>}
   */
  async function applyEarly(providerMessageId) {
    if (!providerMessageId) return;
    const id = String(providerMessageId).slice(0, 128);
    const rows = await ctx.knex(T.earlyStatuses).where('provider_message_id', id).orderBy('id');
    for (const row of rows) {
      const update = {
        providerMessageId: id,
        status: row.status,
        code: row.code,
        at: Number(row.at),
        owner: row.owner || null,
      };
      await api.applyProviderStatus(update);
      await ctx.knex(T.earlyStatuses).where('id', row.id).del();
    }
  }

  /**
   * Ends a message as failed and runs the failure hook (fallback, suppression).
   *
   * @param {object} row
   * @param {string} code
   * @param {object} [extra]
   * @returns {Promise<void>}
   */
  async function fail(row, code, extra = {}) {
    const now = ctx.now();
    const ok = await fenced(row, {
      status: 'failed',
      phase: 'done',
      failed_at: now,
      error_code: String(code).slice(0, 64),
      error_history: pushHistory(row, code),
      lease_token: null,
      lease_until: null,
      advance_at: hasNext(row) ? now + ADVANCE_LEASE_MS : null,
      ...extra,
    });
    if (!ok) return;
    await event(row.id, 'failed', code, now);
    emit(row, 'failed', code);
    await next({ ...row, ...extra, status: 'failed', error_code: code }, code);
  }

  /**
   * Whether a message may be changed or quoted by a request that a provider
   * account signed. A webhook address only proves who called, not that the
   * message it names is theirs.
   *
   * @param {object} row - Message row.
   * @param {string|null|undefined} owner - `twilio:AC…` of the signature; empty: not checked.
   * @returns {Promise<boolean>} Also true when the account of the message was deleted.
   */
  async function belongsTo(row, owner) {
    if (!owner || !row.account_id) return true;
    const account = await deps.accounts.getRowById(row.account_id);
    if (!account) return true;
    return account.provider === 'twilio' && twilioKey(deps.accounts.configOf(account).accountSid) === owner;
  }

  /**
   * Sends one claimed message.
   *
   * @param {object} row - A row returned by `claim` (lease held).
   * @returns {Promise<string>} The resulting status.
   */
  async function dispatch(row) {
    const now = ctx.now();
    if (Number(row.not_after) <= now) {
      if (
        await fenced(row, {
          status: 'expired',
          phase: 'done',
          error_code: 'DEADLINE_PASSED',
          lease_token: null,
          lease_until: null,
        })
      ) {
        await event(row.id, 'expired', 'DEADLINE_PASSED', now);
        emit(row, 'expired', 'DEADLINE_PASSED');
      }
      return 'expired';
    }
    const connected = await accountsFor(row);
    if (!connected.length) {
      await fail(row, 'NO_ACCOUNT');
      return 'failed';
    }
    const sealed = tryOpen(row.payload_sealed, PAYLOAD, ctx.encryptionKey);
    if (!sealed) {
      await fail(row, row.payload_sealed ? 'PAYLOAD_UNREADABLE' : 'PAYLOAD_PURGED');
      return 'failed';
    }
    // WhatsApp runs through Meta and Twilio, and a template is approved at
    // each of them separately: only accounts that can carry this one count.
    const refusals = connected.map((account) => refusal(row, account, sealed.payload));
    const accounts = connected.filter((_, i) => !refusals[i]);
    if (!accounts.length) {
      await fail(row, refusals[0]);
      return 'failed';
    }

    // Per-account rate limit (shared by all processes): defer without
    // spending an attempt when the account is at its limit. Telegram
    // accounts default to 30 messages per second and every Telegram chat
    // to 1 per second (https://core.telegram.org/bots/faq, "My bot is
    // hitting limits").
    const first = accounts[0];
    const limits = parseJson(first.limits, {});
    const second = Math.floor(now / 1000);
    const defer = async () => {
      await fenced(row, { phase: 'queued', next_attempt_at: now + 1_000, lease_token: null, lease_until: null });
      return 'queued';
    };
    if (row.channel === 'telegram') {
      const chat = row.contact_id
        ? `c${row.contact_id}`
        : hashValue(String(sealed.to || ''), 'tg-rate', ctx.encryptionKey).slice(0, 24);
      const perChat = await hit(ctx.knex, `rate:tgchat:${chat}:${second}`, 2_000, 1, now);
      if (perChat > TELEGRAM_PER_CHAT_PER_SECOND) return defer();
    }
    const perSecond = limits.perSecond || DEFAULT_PER_SECOND[first.provider] || null;
    if (perSecond) {
      const hits = await hit(ctx.knex, `rate:${first.id}:${second}`, 2_000, 1, now);
      if (hits > perSecond) return defer();
    }

    const attempt = Number(row.attempts) + 1;
    // The lease starts anew with the request: the last message of a slow batch
    // must not run out of time while its provider is still answering.
    const leaseUntil = ctx.now() + ctx.config.worker.leaseMs;
    if (!(await fenced(row, { phase: 'dispatching', attempts: attempt, lease_until: leaseUntil }))) return 'lost';
    row.attempts = attempt;

    let result = null;
    let usedAccount = null;
    for (const account of accounts) {
      const adapter = ctx.adapter(account.provider);
      const config = deps.accounts.configOf(account);
      const settings = ctx.config.providers[account.provider] || {};
      const statusCallbackUrl =
        account.provider === 'twilio' && ctx.publicUrl
          ? `${ctx.apiBase}/webhooks/twilio/${account.webhook_path}`
          : undefined;
      const send = (payload) =>
        adapter.send({
          config,
          to: sealed.to,
          payload,
          channel: row.channel,
          messageId: row.document_id,
          notAfter: Number(row.not_after),
          now,
          statusCallbackUrl,
          settings,
          fetchImpl: ctx.fetchImpl,
        });
      try {
        result =
          row.channel === 'whatsapp' && adapter.needsContent?.(sealed.payload)
            ? await sendWindowContent(config, sealed.payload, send)
            : await send(sealed.payload);
      } catch (error) {
        result = {
          outcome: 'ambiguous',
          code: String(error?.code || 'ADAPTER_ERROR').slice(0, 64),
          providerMessageId: null,
        };
      }
      usedAccount = account;
      if (result.outcome === 'accepted') {
        await deps.accounts.setHealth(account.id, true, null);
        break;
      }
      if (result.accountProblem) await deps.accounts.setHealth(account.id, false, result.code);
      const templateProblem = Boolean(result.templateProblem) && sealed.payload.kind === 'template';
      if (templateProblem)
        await onTemplateRefused({ ...row, account_id: account.id }, result.code, sealed.payload).catch((error) =>
          ctx.log.warn(`[magic-messagegate] template status not stored: ${error?.code || error?.name || 'Error'}`)
        );
      // Only move on to the next account when the provider certainly did not
      // take the message (throttled/unreachable), or the account itself or
      // its copy of the template is the problem.
      const tryNext =
        result.outcome === 'transient' || (result.outcome === 'rejected' && (result.accountProblem || templateProblem));
      if (!tryNext) break;
    }

    const done = ctx.now();
    const accepted = {
      provider_message_id: result.providerMessageId ? String(result.providerMessageId).slice(0, 128) : null,
      provider_ref: result.providerRef ? String(result.providerRef).slice(0, 64) : null,
      advance_at:
        row.advance_after && REPORTS_DELIVERY.has(row.channel) && hasNext(row)
          ? done + Number(row.advance_after) * 60_000
          : null,
    };
    if (result.outcome === 'accepted' && result.held) {
      // Meta accepted the request but holds the message (template pacing,
      // issue #18): not sent yet, not failed. The status webhook decides.
      const ok = await fenced(row, {
        status: 'held',
        phase: 'done',
        account_id: usedAccount.id,
        ...accepted,
        error_code: String(result.code || 'HELD').slice(0, 64),
        lease_token: null,
        lease_until: null,
      });
      if (ok) {
        await event(row.id, 'held', result.code, done);
        emit(row, 'held', result.code);
        ctx.log.info(`[magic-messagegate] message ${row.document_id} held by the provider (${result.code})`);
        await applyEarly(accepted.provider_message_id);
        for (const update of Array.isArray(result.simulated) ? result.simulated : []) {
          await api.applyProviderStatus({
            providerMessageId: result.providerMessageId,
            status: update.status,
            code: update.code || null,
            at: ctx.now(),
          });
        }
      }
      return 'held';
    }
    if (result.outcome === 'accepted') {
      const ok = await fenced(row, {
        status: 'sent',
        phase: 'done',
        sent_at: done,
        account_id: usedAccount.id,
        ...accepted,
        error_code: null,
        lease_token: null,
        lease_until: null,
      });
      if (ok) {
        await event(row.id, 'sent', null, done);
        emit(row, 'sent');
        ctx.log.debug(`[magic-messagegate] sent ${row.document_id} via ${usedAccount.provider}`);
        await applyEarly(accepted.provider_message_id);
        // Sandbox mode: apply the simulated provider statuses through the
        // same path as real webhooks.
        for (const update of Array.isArray(result.simulated) ? result.simulated : []) {
          await api.applyProviderStatus({
            providerMessageId: result.providerMessageId,
            status: update.status,
            code: update.code || null,
            at: ctx.now(),
          });
        }
      }
      return 'sent';
    }

    if (result.outcome === 'transient') {
      const nextAt = done + delayFor(attempt, result.retryAfterMs);
      if (attempt < Number(row.max_attempts) && nextAt < Number(row.not_after)) {
        const ok = await fenced(row, {
          status: 'queued',
          phase: 'queued',
          next_attempt_at: nextAt,
          error_code: result.code,
          error_history: pushHistory(row, result.code),
          lease_token: null,
          lease_until: null,
        });
        if (ok) await event(row.id, 'retry-scheduled', result.code, done);
        return 'queued';
      }
      await fail(row, result.code || 'RETRIES_EXHAUSTED', { account_id: usedAccount.id });
      return 'failed';
    }

    if (result.outcome === 'rejected') {
      if (result.blocked && row.contact_id) await deps.contacts.suppress(row.contact_id, 'telegram', 'blocked_bot');
      // The provider reports that the recipient unsubscribed there (Twilio
      // 21610, seven.io 407004): record it, so the next send stops at consent.
      if (result.optedOut && row.contact_id) {
        await deps.contacts.setConsent(row.contact_id, row.channel, 'revoked', 'provider-opt-out');
      }
      await fail(row, result.code || 'REJECTED', { account_id: usedAccount.id });
      return 'failed';
    }

    const ok = await fenced(row, {
      status: 'uncertain',
      phase: 'done',
      account_id: usedAccount.id,
      error_code: result.code || 'AMBIGUOUS',
      error_history: pushHistory(row, result.code || 'AMBIGUOUS'),
      lease_token: null,
      lease_until: null,
    });
    if (ok) {
      await event(row.id, 'uncertain', result.code, done);
      emit(row, 'uncertain', result.code);
      ctx.log.warn(
        `[magic-messagegate] message ${row.document_id} uncertain (${result.code}); not retried automatically`
      );
    }
    return 'uncertain';
  }

  /**
   * Builds the query for list filters. It returns a function, because
   * awaiting a knex query runs it.
   *
   * @param {object} [query] - See `find`.
   * @returns {Promise<() => object>} Creates the filtered knex query.
   */
  async function whereFor(query = {}) {
    const conditions = [];
    const add = (fn) => conditions.push(fn);
    if (query.status) add((q) => q.where('status', query.status));
    if (query.channel) add((q) => q.where('channel', query.channel));
    if (query.templateKey) add((q) => q.where('template_key', query.templateKey));
    if (query.accountId) add((q) => q.where('account_id', query.accountId));
    if (query.from) add((q) => q.where('created_at', '>=', Number(query.from)));
    if (query.to) add((q) => q.where('created_at', '<', Number(query.to)));
    if (query.phone) {
      const contactId = await deps.contacts.idByPhone(query.phone, query.country || ctx.config.defaultCountry);
      add((q) => q.where('contact_id', contactId ?? -1));
    }
    if (query.contactId) {
      const contact = await deps.contacts.getRow(query.contactId);
      add((q) => q.where('contact_id', contact ? contact.id : -1));
    }
    if (query.replied === true || query.replied === false) {
      const answered = ctx
        .knex(T.inbound)
        .select(ctx.knex.raw('1'))
        .where('reply_to_message_id', ctx.knex.ref(`${T.messages}.id`));
      // "No reply yet" only makes sense for messages that went out.
      add((q) => (query.replied ? q.whereExists(answered) : q.whereNotNull('sent_at').whereNotExists(answered)));
    }
    return () => conditions.reduce((q, fn) => fn(q), ctx.knex(T.messages));
  }

  const api = {
    toDto,
    TERMINAL,

    /** @param {(row: object, code: string) => Promise<object|null>} fn */
    setFailureHandler(fn) {
      onFailure = fn;
    },

    /** @param {(row: object, code: string, payload: object) => Promise<void>} fn - An account refused its copy of a template. */
    setTemplateRefusedHandler(fn) {
      onTemplateRefused = fn;
    },

    /**
     * Inserts a message. A repeated idempotency key returns the first row.
     *
     * @param {object} input
     * @returns {Promise<{row: object, duplicate: boolean}>}
     */
    async enqueue(input) {
      const now = ctx.now();
      const row = {
        document_id: newId(),
        status: 'queued',
        phase: 'queued',
        channel: input.channel,
        account_id: input.accountId ?? null,
        template_id: input.templateId ?? null,
        template_key: input.templateKey ?? null,
        contact_id: input.contactId ?? null,
        payload_sealed: seal(
          { to: input.to, payload: input.payload, seed: input.seed || null },
          PAYLOAD,
          ctx.encryptionKey
        ),
        content_sealed: sealContent(input.content, ctx.encryptionKey),
        answers_sealed: input.answers ? seal(input.answers, ANSWERS, ctx.encryptionKey) : null,
        advance_after: input.advanceAfterMinutes || null,
        skipped: input.skipped?.length ? JSON.stringify(input.skipped) : null,
        attempts: 0,
        max_attempts: input.maxAttempts ?? ctx.config.retry.delaysMs.length + 1,
        next_attempt_at: now,
        not_after: input.notAfter,
        not_after_fixed: Boolean(input.notAfterFixed),
        idempotency_hash: input.idempotencyHash ?? null,
        chain: JSON.stringify(input.chain || []),
        fallback_of: input.fallbackOf ?? null,
        source: input.source || 'api',
        cost_category: input.costCategory ?? null,
        transactional: Boolean(input.transactional),
        metadata: input.metadata ? JSON.stringify(input.metadata).slice(0, 4000) : null,
        priority: input.priority ?? 100,
        created_at: now,
        updated_at: now,
      };
      try {
        await ctx.knex(T.messages).insert(row);
      } catch (error) {
        if (row.idempotency_hash) {
          const existing = await ctx.knex(T.messages).where('idempotency_hash', row.idempotency_hash).first();
          if (existing) return { row: existing, duplicate: true };
        }
        throw error;
      }
      const saved = await ctx.knex(T.messages).where('document_id', row.document_id).first();
      await event(saved.id, 'queued', null, now);
      emit(saved, 'queued');
      return { row: saved, duplicate: false };
    },

    /** Decrypted payload (server side only). */
    payloadOf: (row) => tryOpen(row.payload_sealed, PAYLOAD, ctx.encryptionKey),

    /** Answers a message offered: `{ multiple, options: [{ title, payload }] }`, or null. */
    answersOf: (row) => (row?.answers_sealed ? tryOpen(row.answers_sealed, ANSWERS, ctx.encryptionKey) : null),

    claim,
    dispatch,

    /**
     * One worker round: claim a batch and dispatch with bounded concurrency.
     *
     * @returns {Promise<{claimed: number, results: string[]}>}
     */
    async tick() {
      const rows = await claim(ctx.config.worker.batchSize);
      const results = [];
      let index = 0;
      const lanes = Array.from({ length: Math.min(ctx.config.worker.concurrency, rows.length) }, async () => {
        while (index < rows.length) {
          const row = rows[index];
          index += 1;
          try {
            results.push(await dispatch(row));
          } catch (error) {
            ctx.log.error(`[magic-messagegate] dispatch failed for ${row.document_id}: ${error?.name || 'Error'}`);
            results.push('error');
          }
        }
      });
      await Promise.all(lanes);
      return { claimed: rows.length, results };
    },

    /**
     * Works until nothing is due, so 200 messages do not wait for 20
     * intervals. Messages deferred by a rate limit are waited for; the run
     * ends after `maxMs` at the latest and continues with the next interval.
     *
     * @param {{maxMs?: number}} [options]
     * @returns {Promise<number>} Messages handled.
     */
    async run({ maxMs = 60_000 } = {}) {
      const end = Date.now() + maxMs;
      let handled = 0;
      stopped = false;
      while (!stopped && Date.now() < end) {
        const moved = await api.advance();
        const { claimed } = await api.tick();
        handled += claimed;
        if (claimed || moved) continue;
        const due = await ctx
          .knex(T.messages)
          .where({ status: 'queued', phase: 'queued' })
          .andWhere('next_attempt_at', '<=', ctx.now() + 1_500)
          .first('id');
        if (!due) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      return handled;
    },

    /** Ends a running `run` after its current batch (shutdown). */
    stop() {
      stopped = true;
    },

    /**
     * Moves messages to their next channel: failures whose process died
     * before it could, and accepted messages without a delivery report in
     * time. Safe to run in every process: a conditional update decides who
     * handles a row.
     *
     * @param {number} [limit]
     * @returns {Promise<number>} Rows handled by this process.
     */
    async advance(limit = 50) {
      const now = ctx.now();
      const rows = await ctx.knex(T.messages).where('advance_at', '<=', now).orderBy('advance_at').limit(limit);
      let handled = 0;
      for (const row of rows) {
        const live = ['sent', 'held', 'failed'].includes(row.status);
        const won = affected(
          await ctx
            .knex(T.messages)
            .where({ id: row.id, status: row.status, advance_at: row.advance_at })
            .update({ advance_at: live ? now + ADVANCE_LEASE_MS : null })
        );
        if (!won || !live) continue;
        handled += 1;
        const late = row.status !== 'failed';
        const code = late ? 'NOT_DELIVERED_IN_TIME' : row.error_code;
        if (late) await event(row.id, 'not-delivered', null, now);
        await next(row, code);
      }
      return handled;
    },

    /**
     * The message that already took over for `messageId`, if any.
     *
     * @param {number} messageId
     * @returns {Promise<object|null>}
     */
    async fallbackFor(messageId) {
      return (await ctx.knex(T.messages).where('fallback_of', messageId).first()) || null;
    },

    /**
     * The contact answered a message, so it arrived: no other channel is needed.
     *
     * @param {number|null} messageId
     * @returns {Promise<void>}
     */
    async answered(messageId) {
      if (!messageId) return;
      await ctx
        .knex(T.messages)
        .where('id', messageId)
        .whereIn('status', ['sent', 'held'])
        .whereNotNull('advance_at')
        .update({ advance_at: null });
    },

    /**
     * Recovers expired leases and expires overdue queued messages. Runs under
     * a database lease so only one process does it per interval.
     *
     * @returns {Promise<{released: number, uncertain: number, expired: number}|null>}
     */
    async maintain() {
      const now = ctx.now();
      if (!(await acquireLease(ctx.knex, 'outbox-maintenance', ctx.nodeId.slice(0, 64), 30_000, now))) return null;
      const released = affected(
        await ctx
          .knex(T.messages)
          .where({ status: 'queued', phase: 'claimed' })
          .andWhere('lease_until', '<', now)
          .update({ phase: 'queued', lease_token: null, lease_until: null, updated_at: now })
      );
      const stuck = await ctx
        .knex(T.messages)
        .where({ status: 'queued', phase: 'dispatching' })
        .andWhere('lease_until', '<', now)
        .limit(500);
      let uncertain = 0;
      for (const row of stuck) {
        const ok = affected(
          await ctx.knex(T.messages).where({ id: row.id, lease_token: row.lease_token, phase: 'dispatching' }).update({
            status: 'uncertain',
            phase: 'done',
            error_code: 'LEASE_EXPIRED_DURING_SEND',
            lease_token: null,
            lease_until: null,
            updated_at: now,
          })
        );
        if (ok) {
          uncertain += 1;
          await event(row.id, 'uncertain', 'LEASE_EXPIRED_DURING_SEND', now);
          emit(row, 'uncertain', 'LEASE_EXPIRED_DURING_SEND');
        }
      }
      const overdue = await ctx
        .knex(T.messages)
        .where({ status: 'queued', phase: 'queued' })
        .andWhere('not_after', '<=', now)
        .limit(500);
      let expired = 0;
      for (const row of overdue) {
        const ok = affected(
          await ctx.knex(T.messages).where({ id: row.id, status: 'queued', phase: 'queued' }).update({
            status: 'expired',
            phase: 'done',
            error_code: 'DEADLINE_PASSED',
            updated_at: now,
          })
        );
        if (ok) {
          expired += 1;
          await event(row.id, 'expired', 'DEADLINE_PASSED', now);
          emit(row, 'expired', 'DEADLINE_PASSED');
        }
      }
      await ctx
        .knex(T.earlyStatuses)
        .where('created_at', '<', now - EARLY_KEEP_MS)
        .del();
      return { released, uncertain, expired };
    },

    /**
     * @param {string} providerMessageId - Message another one quotes.
     * @param {string} owner - `twilio:AC…` of the request's signature.
     * @returns {Promise<boolean>} It was sent through this provider account.
     */
    async sentThrough(providerMessageId, owner) {
      const row = await ctx
        .knex(T.messages)
        .where('provider_message_id', String(providerMessageId).slice(0, 128))
        .first();
      return Boolean(row) && belongsTo(row, owner);
    },

    /**
     * Applies a provider status (webhook). Statuses only move forward;
     * `failed` after `sent` (or `held`) is accepted, `failed` after delivery
     * is ignored. Leaving `held` records a `released` event and clears the
     * hold code.
     *
     * @param {{providerMessageId: string, status: 'sent'|'delivered'|'read'|'failed', at?: number, code?: string|null, owner?: string|null}} update -
     *   `owner`: provider account that signed the report (see `belongsTo`)
     * @param {number} [tries] - Attempts when another report changes the message at the same moment.
     * @returns {Promise<object|null>} The updated row or null.
     */
    async applyProviderStatus(update, tries = 4) {
      if (!update.providerMessageId) return null;
      const providerId = String(update.providerMessageId).slice(0, 128);
      const find = () => ctx.knex(T.messages).where('provider_message_id', providerId).first();
      const at = Number(update.at) || ctx.now();
      let row = await find();
      if (!row) {
        // Faster than the answer to our request, or a message of another
        // system on the same number. Keep it, then look again: the sender
        // stores the id first and reads the kept reports second.
        if (!['delivered', 'read', 'failed'].includes(update.status)) return null;
        const early = {
          provider_message_id: providerId,
          status: update.status,
          code: update.code ? String(update.code).slice(0, 64) : null,
          owner: update.owner || null,
          at,
          created_at: ctx.now(),
        };
        await ctx.knex(T.earlyStatuses).insert(early);
        row = await find();
        if (!row) return null;
        await ctx
          .knex(T.earlyStatuses)
          .where({ provider_message_id: providerId, status: update.status, owner: early.owner })
          .del();
      }
      if (!(await belongsTo(row, update.owner))) return null;
      const current = row.status;
      if (update.status === 'failed') {
        if (!['sent', 'held', 'uncertain', 'queued'].includes(current)) return row;
        const ok = affected(
          await ctx
            .knex(T.messages)
            .where({ id: row.id, status: current })
            .update({
              status: 'failed',
              phase: 'done',
              failed_at: at,
              error_code: String(update.code || 'PROVIDER_FAILED').slice(0, 64),
              error_history: pushHistory(row, update.code || 'PROVIDER_FAILED'),
              advance_at: hasNext(row) ? ctx.now() + ADVANCE_LEASE_MS : null,
              updated_at: ctx.now(),
            })
        );
        if (!ok) return tries > 1 ? api.applyProviderStatus(update, tries - 1) : row;
        await event(row.id, 'failed', update.code, at);
        emit(row, 'failed', update.code);
        const failed = await ctx.knex(T.messages).where('id', row.id).first();
        await next(failed, update.code || 'PROVIDER_FAILED');
        return failed;
      }
      const target = update.status;
      if (!(target in RANK) || current === 'failed' || current === 'discarded' || current === 'expired') return row;
      if (RANK[target] <= (RANK[current] ?? 0)) return row;
      const values = { status: target, updated_at: ctx.now() };
      if (current === 'held') values.error_code = null;
      if (target === 'sent' && !row.sent_at) values.sent_at = at;
      if (target === 'delivered' || target === 'read') {
        values.delivered_at = row.delivered_at || at;
        values.payload_sealed = null;
        values.advance_at = null;
        if (!row.sent_at) values.sent_at = at;
      }
      if (target === 'read') values.read_at = at;
      const ok = affected(await ctx.knex(T.messages).where({ id: row.id, status: current }).update(values));
      // "delivered" and "read" often arrive together: the slower one is
      // applied to the new state instead of being dropped.
      if (!ok) return tries > 1 ? api.applyProviderStatus(update, tries - 1) : row;
      if (current === 'held') await event(row.id, 'released', row.error_code, at);
      await event(row.id, target, null, at);
      emit(row, target);
      if (row.contact_id && (target === 'delivered' || target === 'read')) {
        await deps.contacts.touch(row.contact_id, target === 'read' ? 'read' : 'delivered', at);
        if (target === 'read') await deps.contacts.touch(row.contact_id, 'delivered', at);
        if (row.channel === 'whatsapp') await deps.contacts.setWhatsappReachability(row.contact_id, 'ok');
        if (row.channel === 'rcs') await deps.contacts.setRcsCapability(row.contact_id, 'capable');
      }
      return ctx.knex(T.messages).where('id', row.id).first();
    },

    /**
     * @param {string} documentId
     * @returns {Promise<object|null>}
     */
    async getRow(documentId) {
      return (await ctx.knex(T.messages).where('document_id', String(documentId).slice(0, 32)).first()) || null;
    },

    /**
     * Message with its status timeline.
     *
     * @param {string} documentId
     * @returns {Promise<object>}
     */
    async detail(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      const events = await ctx
        .knex(T.events)
        .where('message_id', row.id)
        .orderBy([{ column: 'at' }, { column: 'id' }]);
      const fallbacks = await successors(row);
      const recipients = await deps.contacts.recipientsByIds([row.contact_id]);
      return {
        ...toDto(row),
        recipient: recipients.get(row.contact_id) || null,
        timeline: events.map((e) => ({ type: e.type, code: e.code || null, at: Number(e.at) })),
        fallbacks: fallbacks.map((f) => ({ id: f.document_id, channel: f.channel, status: f.status })),
        // Sending again needs a confirmation: the contact may get it twice.
        takenOver: takenOver(row, fallbacks),
      };
    },

    /**
     * Rows of one page that match the filters, newest first.
     *
     * @param {{page?: number, pageSize?: number, status?: string, channel?: string, templateKey?: string, accountId?: number, contactId?: string, phone?: string, replied?: boolean, from?: number, to?: number}} [query]
     * @returns {Promise<{rows: object[], pagination: object}>}
     */
    async find(query = {}) {
      const page = Math.max(1, Math.min(Number(query.page) || 1, 2000));
      const pageSize = Math.max(1, Math.min(Number(query.pageSize) || 25, 100));
      const q = (await whereFor(query))();
      const [{ total }] = await q.clone().count({ total: '*' });
      const rows = await q
        .orderBy('id', 'desc')
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return {
        rows,
        pagination: { page, pageSize, total: Number(total), pageCount: Math.ceil(Number(total) / pageSize) },
      };
    },

    /**
     * The newest matching rows without paging (exports).
     *
     * @param {object} query - Filters of `find`.
     * @param {number} limit
     * @returns {Promise<{rows: object[], total: number}>}
     */
    async findAll(query, limit) {
      const q = (await whereFor(query))();
      const [{ total }] = await q.clone().count({ total: '*' });
      return { rows: await q.orderBy('id', 'desc').limit(limit), total: Number(total) };
    },

    /**
     * Paginated, filtered list with masked recipients (no text, no replies;
     * see `core/message-log.js` for those).
     *
     * @param {object} [query] - See `find`.
     * @returns {Promise<{results: object[], pagination: object}>}
     */
    async list(query) {
      const { rows, pagination } = await api.find(query);
      const recipients = await deps.contacts.recipientsByIds(rows.map((r) => r.contact_id));
      return {
        results: rows.map((r) => ({ ...toDto(r), recipient: recipients.get(r.contact_id) || null })),
        pagination,
      };
    },

    /**
     * Admin: schedules a failed, uncertain or expired message again.
     *
     * @param {string} documentId
     * @param {{confirmDuplicateRisk?: boolean}} [options]
     * @returns {Promise<object>} DTO
     * @throws {MessageGateError} NOT_FOUND, STATE_CHANGED, PAYLOAD_PURGED, DEADLINE_PASSED, and
     *   CONFIRMATION_REQUIRED when the contact may already have it (outcome unknown, or another channel took over)
     */
    async retry(documentId, { confirmDuplicateRisk = false } = {}) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      if (!['failed', 'uncertain', 'expired'].includes(row.status)) throw new MessageGateError('STATE_CHANGED');
      if (!row.payload_sealed) throw new MessageGateError('PAYLOAD_PURGED');
      if (!confirmDuplicateRisk && (row.status === 'uncertain' || takenOver(row, await successors(row))))
        throw new MessageGateError('CONFIRMATION_REQUIRED');
      const now = ctx.now();
      if (row.not_after_fixed && Number(row.not_after) <= now) throw new MessageGateError('DEADLINE_PASSED');
      const notAfter = row.not_after_fixed
        ? Number(row.not_after)
        : Math.max(Number(row.not_after), now + ctx.config.defaultNotAfterHours * 3_600_000);
      const ok = affected(
        await ctx
          .knex(T.messages)
          .where({ id: row.id, status: row.status })
          .update({
            status: 'queued',
            phase: 'queued',
            next_attempt_at: now,
            not_after: notAfter,
            max_attempts: Number(row.attempts) + 1,
            advance_at: null,
            lease_token: null,
            lease_until: null,
            updated_at: now,
          })
      );
      if (!ok) throw new MessageGateError('STATE_CHANGED');
      await event(row.id, 'retry-requested', null, now);
      return toDto(await api.getRow(documentId));
    },

    /**
     * Admin: discards a queued, failed, uncertain or expired message.
     *
     * @param {string} documentId
     * @returns {Promise<object>}
     */
    async discard(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      if (
        !['queued', 'failed', 'uncertain', 'expired'].includes(row.status) ||
        (row.status === 'queued' && row.phase !== 'queued')
      ) {
        throw new MessageGateError('STATE_CHANGED');
      }
      const now = ctx.now();
      const ok = affected(
        await ctx.knex(T.messages).where({ id: row.id, status: row.status, phase: row.phase }).update({
          status: 'discarded',
          phase: 'done',
          payload_sealed: null,
          content_sealed: null,
          answers_sealed: null,
          advance_at: null,
          updated_at: now,
        })
      );
      if (!ok) throw new MessageGateError('STATE_CHANGED');
      await event(row.id, 'discarded', null, now);
      emit(row, 'discarded');
      return toDto(await api.getRow(documentId));
    },

    /**
     * Admin: resolves an uncertain message as sent (the recipient confirmed it).
     *
     * @param {string} documentId
     * @returns {Promise<object>}
     */
    async markSent(documentId) {
      const row = await api.getRow(documentId);
      if (!row) throw new MessageGateError('NOT_FOUND');
      if (row.status !== 'uncertain') throw new MessageGateError('STATE_CHANGED');
      const now = ctx.now();
      const ok = affected(
        await ctx
          .knex(T.messages)
          .where({ id: row.id, status: 'uncertain' })
          .update({ status: 'sent', sent_at: now, payload_sealed: null, updated_at: now })
      );
      if (!ok) throw new MessageGateError('STATE_CHANGED');
      await event(row.id, 'marked-sent', null, now);
      return toDto(await api.getRow(documentId));
    },

    /**
     * Retention: removes old messages, events and webhook receipts.
     *
     * @param {{messageDays: number, receiptDays: number}} retention
     * @returns {Promise<{messages: number, receipts: number}|null>}
     */
    async purge(retention) {
      const now = ctx.now();
      if (!(await acquireLease(ctx.knex, 'retention', ctx.nodeId.slice(0, 64), 10 * 60_000, now))) return null;
      const cutoff = now - retention.messageDays * 86_400_000;
      // Ids are read first: MySQL rejects LIMIT inside IN subqueries and
      // deleting from a table that the subquery reads.
      const ids = (
        await ctx
          .knex(T.messages)
          .select('id')
          .where('created_at', '<', cutoff)
          .whereIn('status', [...TERMINAL, 'uncertain', 'held', 'sent'])
          .limit(5000)
      ).map((r) => r.id);
      let messages = 0;
      if (ids.length) {
        await ctx.knex(T.events).whereIn('message_id', ids).del();
        messages = affected(await ctx.knex(T.messages).whereIn('id', ids).del());
      }
      const receipts = affected(
        await ctx
          .knex(T.receipts)
          .where('received_at', '<', now - Math.max(7, Number(retention.receiptDays) || 7) * 86_400_000)
          .del()
      );
      await ctx
        .knex(T.linkTokens)
        .where('expires_at', '<', now - 86_400_000)
        .del();
      await ctx.knex(T.counters).where('expires_at', '<', now).del();
      await ctx.knex(T.attachmentLinks).where('expires_at', '<', now).del();
      await ctx
        .knex(T.numberChecks)
        .where('checked_at', '<', now - 365 * 86_400_000)
        .del();
      return { messages, receipts };
    },

    /** Log helper without PII. */
    ref: (row) => logRef(row?.document_id),
  };
  return api;
}

module.exports = { createOutbox, TERMINAL };
