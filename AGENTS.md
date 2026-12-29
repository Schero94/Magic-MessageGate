# AGENTS.md: Magic MessageGate API contract

This file is for AI coding agents (Codex, Claude Code, Cursor, …) and developers who integrate with `strapi-plugin-magic-messagegate`. It is the exact contract of version 1.x (1.1 added RCS, attachments, number checks, inbound messages, dry runs, the sandbox and the outgoing webhook). Everything here matches the code in `server/src`; when in doubt, the code wins and this file is a bug.

Plugin id: `magic-messagegate`. Channels: `whatsapp` (Meta WhatsApp Cloud API or Twilio), `rcs` (Twilio), `telegram` (Bot API), `sms` (seven.io or Twilio).

The loop: **send → receive → process → automate.** Send with `messages.send`, receive every reply as a `messagegate.message.received` event, read it (`inbound.get`, `inbound.getMedia`, `conversations.history`), answer with `messages.reply`, and mark it done with `inbound.markProcessed`.

## Rules for agents

Do:

- Send through `strapi.plugin('magic-messagegate').service('messages').send(...)` on the server, or `POST /api/magic-messagegate/messages` with a Strapi **API token** from another service.
- Pass an `idempotencyKey` for every send that may be retried by your code (order id, event id). A second call with the same key returns the first message with `duplicate: true` and sends nothing.
- Pass `notAfter` for anything time-bound (login codes, appointment reminders). A message is never sent after it, not even by an admin retry.
- Use approved WhatsApp templates for business-initiated messages. Free text (`text`) only works inside the 24-hour window after the contact's last WhatsApp message to the same business number; MessageGate sends it through that number.
- Record consent (`POST /consent` or `service('contacts').grantConsent`) when your app collects it. Sending needs `granted` consent for the channel (also for `rcs`) unless the template category is `AUTHENTICATION` and you pass `transactional: true`.
- Leave `channel` on `auto` unless the app needs one channel. MessageGate then uses the first channel that reaches the contact, SMS last.
- Switch on `error.details.code`, never on the message text.
- Listen to the `messagegate.*` events on `strapi.eventHub` instead of polling. Do the work after the event (queue it in your app); never block the provider webhook.
- Use `send(input, { dryRun: true })` or `POST /messages` with `"dryRun": true` in tests to see the route and payload without sending.
- Use `providers.mode: 'sandbox'` in app tests and CI (no network, no cost, deterministic outcomes).
- Make inbound workers idempotent with `inbound.markProcessed(id)`: only the first call returns `alreadyProcessed: false`.

Don't:

- Don't call Meta, Telegram, seven.io or Twilio directly for messages that MessageGate should track; statuses, fallback and consent would be bypassed.
- Don't send the same message again yourself after an `uncertain` status. The provider may have delivered it; MessageGate leaves the decision to an admin.
- Don't use the Content API from a browser or with a users-permissions login. It is for servers with an API token (end users are refused unless `contentApi.allowUsersPermissions` is on).
- Don't put personal data in `metadata` or `tags`. They are stored in plain text and shown to admins.
- Don't expect "online", "exists on WhatsApp" or "RCS capable" pre-checks. The official APIs don't offer them (Twilio has no RCS capability lookup); MessageGate learns WhatsApp (error 131026) and RCS (Twilio 63036) from sends.
- Don't act on `replyTo` alone when a mistake would hurt: with `replyMatch: 'recent'` MessageGate matched the reply by time. `replyMatch: 'quoted'` is certain. Taps on WhatsApp and Telegram and poll votes always have it, RCS taps when Twilio names the message. An answer typed as a number by SMS has a `buttonPayload` with `replyMatch: 'recent'`: it belongs to the newest question sent to that contact.
- Don't compare `replyTo` with the id that `send` returned. When the next channel took over, the contact answers the later message, which has its own id. Pass your reference as `metadata` when sending and read it from `messages.get(replyTo)`; it stays the same on every channel.
- Don't send one-time codes as free text without `logText: false`. MessageGate recognises codes by the template (authentication category, key, variable names), not by the text.
- Don't log inbound text, captions or files. They are personal data; MessageGate stores them encrypted and deletes them after `inbound.retentionDays`.
- E-mail is never sent by MessageGate itself. The `email` step only hands the message to Magic Mail when the owner turned `fallback.emailEnabled` on (off by default).

## Server API (inside Strapi)

```js
const mg = strapi.plugin('magic-messagegate');

const result = await mg.service('messages').send({
  to: '+4915123456789', // or userId (users-permissions id) or contactId
  channel: 'auto', // 'auto' | 'whatsapp' | 'rcs' | 'telegram' | 'sms'
  template: 'order_shipped', // template key
  language: 'de',
  variables: { first_name: 'Anna', order_id: 'A-10423' },
  attachment: { fileId: 42 }, // optional: media library file, or { url, mimeType }
  idempotencyKey: 'order-shipped-A-10423',
  notAfter: new Date(Date.now() + 24 * 3600_000),
});
// → { id: 'k3j9…', status: 'queued', channel: 'whatsapp', duplicate: false }
```

| Service         | Method                                                                                                                    | Returns                                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `messages`      | `send(input, { source?, dryRun? })`                                                                                       | `{ id, status, channel, duplicate }`; with `dryRun: true` the dry-run result (below)                                                |
| `messages`      | `preview(input)`                                                                                                          | dry-run result: route, account, rendered payload, errors; nothing is queued or charged                                              |
| `messages`      | `reply(inboundId, input, { dryRun? })`                                                                                    | like `send`, on the channel and account of the inbound message                                                                      |
| `messages`      | `get(id, { revealPhone?, withReplies? })`                                                                                 | log entry with timeline and replies (see "Message log")                                                                             |
| `messages`      | `list({ page?, pageSize?, status?, channel?, templateKey?, contactId?, phone?, replied?, from?, to? }, { revealPhone? })` | `{ results: log entry[], pagination }`, newest first                                                                                |
| `messages`      | `retry(id, { confirmDuplicateRisk? })`                                                                                    | message detail; needs `confirmDuplicateRisk: true` when the contact may already have it (`uncertain`, or `takenOver` in the detail) |
| `messages`      | `cancel(id)`                                                                                                              | message detail (status `discarded`)                                                                                                 |
| `messages`      | `markSent(id)`                                                                                                            | message detail; closes an `uncertain` message as sent, after a look into the provider's console                                     |
| `templates`     | `render(key, language, variables, channel)`                                                                               | `{ templateId, key, language, channel, approvalStatus, preview, payload, sms? }`, nothing is sent                                   |
| `templates`     | `define({ key, language, name, channels, message, variables?, category?, submit?, overwrite? })`                          | `{ change: 'created' \| 'updated' \| 'unchanged', template, submissions }`; one template for all channels, see "Set up from code"   |
| `templates`     | `list({ channel?, status?, search? })`, `get(id)`                                                                         | template DTOs, one per channel and language, with `approvals`                                                                       |
| `templates`     | `create(input)`, `update(id, patch)`, `remove(id)`                                                                        | a template for one channel; `update` makes it independent of its template for all channels                                          |
| `templates`     | `submit(id, accountId?)`                                                                                                  | `{ template, submissions }`; without `accountId` wherever the provider doesn't have it yet, with it also again after a rejection    |
| `templates`     | `sync(accountId)`                                                                                                         | `{ updated, unknown, imported }`; reads the templates of a WhatsApp account from Meta or Twilio                                     |
| `compositions`  | `list()`, `get(id)`, `create(input)`, `update(id, input)`, `remove(id)`                                                   | the templates for all channels; `update` takes the `version` it is based on                                                         |
| `accounts`      | `define({ channel, provider, name, config, isDefault?, priority?, limits?, isActive?, loginFrom?, test? })`               | `{ change, account, test }`, see "Set up from code"                                                                                 |
| `accounts`      | `list()`, `get(id)`, `create(input)`, `update(id, patch)`, `remove(id)`                                                   | accounts without their secrets                                                                                                      |
| `accounts`      | `test(id)`                                                                                                                | `{ ok, code, info }`; calls the provider and registers the webhook                                                                  |
| `settings`      | `get()`, `update(patch)`                                                                                                  | all settings; `update` changes only what the patch names                                                                            |
| `analytics`     | `summary({ from?, to? })`                                                                                                 | numbers per channel, template and day, the last 30 days by default                                                                  |
| `contacts`      | `upsert(phone, { userId?, locale? })`                                                                                     | contact DTO (phone masked)                                                                                                          |
| `contacts`      | `grantConsent(contactId, channel, source?)`                                                                               | `undefined`                                                                                                                         |
| `contacts`      | `revokeConsent(contactId, channel, source?)`                                                                              | `undefined`                                                                                                                         |
| `contacts`      | `get(contactId)`, `list({ page?, pageSize?, phone? })`                                                                    | contact DTO with consents and blocks; phones masked                                                                                 |
| `contacts`      | `unblock(contactId, channel)`                                                                                             | contact DTO; lifts the block of a channel                                                                                           |
| `contacts`      | `export(contactId)`, `erase(contactId)`                                                                                   | everything stored about a person, with full number and texts; `erase` deletes it for good                                           |
| `telegram`      | `createLink(contactId, accountId?)`                                                                                       | `{ url, token, expiresInMinutes: 30 }`, `url` is `https://t.me/<bot>?start=…`                                                       |
| `lookup`        | `check(phone, { remote?, hlr?, rcs? })`                                                                                   | lookup result (see below)                                                                                                           |
| `lookup`        | `capabilities(phone)`                                                                                                     | `{ valid, e164, type, active, whatsapp, rcs, telegramLinked, checkedAt }`, never paid                                               |
| `lookup`        | `budget()`                                                                                                                | paid checks used this month and the monthly budget                                                                                  |
| `inbound`       | `get(id, { revealPhone? })`                                                                                               | inbound DTO with decrypted text (see below)                                                                                         |
| `inbound`       | `list({ page?, pageSize?, channel?, kind?, contactId?, phone?, replyTo?, processed?, from?, to? }, { revealPhone? })`     | `{ results, pagination }`, newest first                                                                                             |
| `inbound`       | `markProcessed(id)`                                                                                                       | `{ id, processedAt, alreadyProcessed }`                                                                                             |
| `inbound`       | `getMedia(id, { as: 'buffer' \| 'stream' \| 'base64' })`                                                                  | `{ data, mime, size, filename, caption }`; only when `media.status` is `ready`                                                      |
| `inbound`       | `createMediaUrl(id, { ttlSeconds? })`                                                                                     | `{ url, expiresAt }`: signed https URL, 30–3600 s (default 300)                                                                     |
| `inbound`       | `onReceived(handler)`                                                                                                     | unsubscribe function; same as `strapi.eventHub.on('messagegate.message.received', …)`                                               |
| `inbound`       | `onMediaScan(async (file) => 'clean' \| 'infected')`                                                                      | registers a virus scanner (per process; register it in every process)                                                               |
| `conversations` | `history(contactId \| { inboundId }, { limit?, since?, until?, includeMedia? })`                                          | `{ contactId, items, hasMore }`: inbound and outbound in time order (see below)                                                     |
| `conversations` | `list({ limit?, channel?, unread?, open?, phone? }, { revealPhone? })`                                                    | `{ results: [{ contactId, contact, unread, open, last }], hasMore }`: contacts that wrote, latest activity first                    |
| `conversations` | `markProcessed(contactId, upTo?)`                                                                                         | `{ processed }`; marks the messages of a contact as done, up to `receivedAt` = `upTo` (default: now)                                |
| `sandbox`       | `simulateInbound(input)`                                                                                                  | inbound DTO; sandbox mode only (`SANDBOX_ONLY` otherwise)                                                                           |
| `sandbox`       | `drain({ maxRounds? })`                                                                                                   | runs the send and media workers until nothing is due (sandbox mode only)                                                            |
| `sandbox`       | `numbers`                                                                                                                 | the magic test numbers                                                                                                              |

### `send` input

| Field                  | Type                                                       | Rules                                                                                                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `to`                   | string                                                     | phone number, parsed to E.164 with the default country (`DE`); 3–40 chars                                                                                                                                                   |
| `userId`               | integer                                                    | alternative to `to`: users-permissions user linked to a contact                                                                                                                                                             |
| `contactId`            | string                                                     | alternative to `to`                                                                                                                                                                                                         |
| `email`                | string                                                     | used only by the opt-in e-mail fallback (Magic Mail)                                                                                                                                                                        |
| `channel`              | `auto` \| `whatsapp` \| `rcs` \| `telegram` \| `sms`       | default `auto` = routing rules, then the default chain (`rcs → whatsapp → telegram → sms`)                                                                                                                                  |
| `template`             | string `^[a-z][a-z0-9_]{0,119}$`                           | template key; `template`, `text` or `attachment` is required                                                                                                                                                                |
| `language`             | string, e.g. `de`, `pt_BR`                                 | picks the template variant                                                                                                                                                                                                  |
| `variables`            | object, ≤ 50 keys, values string ≤ 1024 / number / boolean | validated against the template's variable definitions                                                                                                                                                                       |
| `text`                 | string 1–4096                                              | free text (WhatsApp only inside the 24-hour window); optional with an `attachment`                                                                                                                                          |
| `buttons`              | 1–3 × `{ payload, title }`                                 | only with `text`: WhatsApp reply buttons, Telegram inline keyboard; `payload` `^[A-Za-z0-9_.:-]{1,64}$`, `title` ≤ 20                                                                                                       |
| `attachment`           | `{ fileId }` or `{ url, mimeType? }`, optional `filename`  | see "Attachments"                                                                                                                                                                                                           |
| `idempotencyKey`       | string 1–200                                               | scoped per caller (API token or service)                                                                                                                                                                                    |
| `notAfter`             | Date, ISO string with offset, or epoch ms                  | final deadline; default `defaultNotAfterHours` (24)                                                                                                                                                                         |
| `transactional`        | boolean                                                    | with an `AUTHENTICATION` template: no consent needed                                                                                                                                                                        |
| `tags`                 | string[] ≤ 10, each ≤ 40                                   | used by routing rules                                                                                                                                                                                                       |
| `accountId`            | string                                                     | send through this account only                                                                                                                                                                                              |
| `priority`             | `high` \| `normal` \| `low`                                | worker order                                                                                                                                                                                                                |
| `metadata`             | object ≤ 20 keys                                           | stored, never sent                                                                                                                                                                                                          |
| `fallbackAfterMinutes` | integer 0–1440                                             | with `auto`: minutes without a delivery report until the next channel takes over (RCS and WhatsApp only); `0` = only after a failure. Default: `routing.nextChannelAfterMinutes` (0). The contact may get the message twice |
| `logText`              | boolean                                                    | default `true`; `false` keeps the text of this message out of the log (codes, passwords)                                                                                                                                    |

Unknown fields are rejected (`INVALID_REQUEST`). `dryRun` is an option (service) or a body field (Content API), not part of the input.

### Channel chain and RCS

`auto` tries the channels of the matching routing rule, else `routing.defaultChain` (`rcs → whatsapp → telegram → sms`; a saved chain stays as it is, except that saving the settings refuses a new chain with SMS before another channel). A channel is skipped when it cannot reach the contact (the codes show up in the dry-run `steps`): no account, no consent, suppressed, WhatsApp window closed, not on WhatsApp (learned from Meta 131026 or Twilio 63024), not RCS capable (learned Twilio 63036, trusted for 72 hours, because 63036 also covers a phone that is off or offline), not linked (Telegram), attachment not possible, text too long for the account or an empty value Twilio does not accept. `send()` throws such an error only when no other channel works. A terminal failure after sending (for example RCS `undelivered` with 63036) runs the next channel once.

What is known before sending: Telegram reaches only contacts who linked their chat (`NOT_LINKED` otherwise). For WhatsApp and RCS there is no official check in advance, so the attempt itself is the check, and its result is remembered (WhatsApp 30 days or until the contact writes, RCS 72 hours).

When a message is accepted but not delivered:

| Situation                                               | Next channel                                                                                                                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `failed` (refused, undeliverable, dropped by Meta)      | at once                                                                                                                                                                  |
| `sent` or `held` on RCS or WhatsApp, no delivery report | only with a time limit: `fallbackAfterMinutes` or `routing.nextChannelAfterMinutes` (timeline event `not-delivered`, code `NOT_DELIVERED_IN_TIME` in the fallback event) |
| delivered, read, or answered by the contact             | never                                                                                                                                                                    |
| `sent` on Telegram                                      | never; Telegram reports no delivery, so an accepted message counts as final                                                                                              |
| `uncertain`                                             | never; the provider may have the message, an admin decides                                                                                                               |

Each message has at most one successor, however many processes and webhooks are involved. After a time limit the first message can still arrive later: Meta keeps trying for up to 30 days, and a phone that was off gets its RCS message when it is back. That is why the limit is off by default. The log entry in the service (`messages.get`, `messages.list`) has `skipped: [{ channel, code }]` for the channels passed over and `nextChannelAt` (epoch ms or `null`) while a time limit runs.

### Messages for all channels

An admin writes a message once under **Templates** (a _composition_); saving compiles one normal template per channel with the same key and language. Sending is the same as for every template: `send({ template: key, variables })`. A template DTO of such a message has `compositionId`. If somebody edits the template of one channel on its own, it becomes independent and later changes of the message leave it alone.

| Part                | RCS                           | WhatsApp                                                                          | Telegram                                                                  | SMS                                     |
| ------------------- | ----------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------- |
| buttons             | quick replies on the card     | quick replies                                                                     | inline keyboard                                                           | numbered lines plus an instruction      |
| list                | quick replies                 | list message inside the 24-hour window, otherwise the template with quick replies | inline keyboard                                                           | numbered lines                          |
| poll                | quick replies                 | quick replies                                                                     | non-anonymous `sendPoll`; buttons while the bot does not report votes yet | numbered lines, several numbers allowed |
| link / phone / copy | link, phone; code in the text | 2 links, 1 phone, 1 code (≤ 15 characters); the rest in the text                  | link, code; phone in the text                                             | in the text                             |
| file                | on the card                   | header media                                                                      | photo, document or signed link                                            | signed link                             |

Limits: text 1024 characters, 10 answers with titles up to 20 characters, 5 links, calls or codes. Inside the 24-hour window an unapproved WhatsApp template can still go out as an interactive message, when that form carries everything: up to 3 answers, a list, or one link.

**Answers are the same on every channel.** A tap, a vote and a typed number arrive as `kind: 'button'` with `buttonPayload` and `buttonTitle`:

| Contact does                           | `buttonPayload` | `replyMatch`                                                          | `text`                   |
| -------------------------------------- | --------------- | --------------------------------------------------------------------- | ------------------------ |
| taps "Yes" on WhatsApp or Telegram     | `yes`           | `quoted`                                                              | as the provider sends it |
| taps "Yes" on RCS                      | `yes`           | `quoted` when Twilio sends `OriginalRepliedMessageSid`, else `recent` | as the provider sends it |
| votes for "Mon" and "Wed" on Telegram  | `mon,wed`       | `quoted`                                                              | `null`                   |
| writes `1`, `1.` or `Yes` by SMS       | `yes`           | `recent`                                                              | the typed text           |
| types `Yes` on WhatsApp through Twilio | `yes`           | `quoted`, else `recent` when it is the newest message                 | the typed text           |
| writes `1 3` by SMS (several allowed)  | `mon,wed`       | `recent`                                                              | the typed text           |

A changed Telegram vote arrives as a new inbound message; a withdrawn one is ignored. The meaning of the numbers is stored with the sent message, so editing the template later changes nothing. An SMS that is no answer stays `kind: 'text'`, and opt-out keywords win over answers. Answers by SMS need a sender that can receive (a phone number, not a name).

Admin API (admin session with `templates.read` or `templates.manage`; not for API tokens): `GET /magic-messagegate/compositions[/:id]`, `POST /magic-messagegate/compositions`, `PUT` and `DELETE /magic-messagegate/compositions/:id`. Body: `{ key, language, name, category, message: { title?, text, texts?, footer?, media?, answers?: { kind: 'buttons' | 'list' | 'poll', question?, multiple?, options: [{ title, payload, description? }] }, actions?: [{ type: 'link' | 'phone' | 'copy', title, url | phone | value }] }, variables, channels, isActive, replace?, version? }`. `replace` lists channels whose independent template is overwritten; a `version` that is no longer current answers `409 STATE_CHANGED`.

RCS goes through a Twilio Messaging Service that holds your approved RCS sender (`messagingServiceSid` on the RCS account). MessageGate sends `To=rcs:+…`, so Twilio does not fall back on its own and MessageGate's chain decides; set `twilioFallback: true` on the account to let Twilio fall back to SMS instead (the SMS then goes out before WhatsApp and Telegram are tried). Plain-text RCS templates (`{ text, mediaUrl? }`) are approved on save; a rich card (`title`, up to 11 `buttons` of type `URL`, `PHONE_NUMBER` or `QUICK_REPLY` with `payload`) becomes a Twilio Content template with **Create on Twilio** (`POST /templates/:id/submit` with a Twilio account) and is sent with `ContentSid` and numbered `ContentVariables` in the stored `variableOrder`.

### WhatsApp through Meta or Twilio

A WhatsApp account has `provider: 'meta'` or `'twilio'`. `send()`, events, answers, windows and statuses are the same for both, so app code never has to know the provider. Admins can connect both; pass `accountId` only to force one.

- **Approval.** Meta reviews the templates of both providers, but each provider keeps its own copy. The template DTO lists them: `approvals: [{ provider: 'meta', status, reason }, { provider: 'twilio', owner: 'AC…', contentSid: 'HX…', status, reason }]`. `approvalStatus` is the best of them, so `APPROVED` means that at least one account can send. `POST /templates/:id/submit` with `{ accountId }` submits to the provider of that account.
- **Which account sends.** The default one, then by priority, among the accounts whose provider approved the template. If it fails because of the account (expired token, number not registered, daily limit) or because its copy of the template was paused or deleted, the next one sends the same message. With an explicit `accountId` nothing else is tried; if its copy is not approved, the call fails with `TEMPLATE_NOT_APPROVED`. Inside the 24-hour window, free text and answers go through the number the contact wrote to. So do templates to a contact known only by a WhatsApp user ID, because that ID is only valid for the business it was written to.
- **Status changes.** Meta reports them by webhook. Twilio has no webhook for them, so MessageGate asks: every 5 minutes while a template waits, every 6 hours once it is approved, every hour while it is paused. `messagegate.template.status-changed` carries `provider: 'twilio'` for these.
- **Variables.** Twilio refuses empty values. If an optional variable is empty, the message goes through Meta when Meta approved the template too; otherwise WhatsApp is skipped, and without another channel the call fails with `MISSING_VARIABLE`.
- **Files.** Up to 16 MB through Twilio, and the name of a document comes from its URL. [Twilio drops the text](https://www.twilio.com/docs/messaging/api/message-resource) next to a PDF or a video, so MessageGate never sends the two together there: Meta or the next channel takes the message, otherwise the call fails with `ATTACHMENT_UNSUPPORTED` (`details.reason: 'caption'`). Send the file without `text` and the text on its own. Pictures keep their text. In a template with a file header, the file must be on the same domain as the sample Meta approved, because only the path is variable.
- **Free text.** Up to 1,600 characters through Twilio, 4,096 through Meta. For a longer text the next channel is used, otherwise the call fails with `INVALID_REQUEST` (`details.reason: 'too_long'`).
- **Buttons, lists and links in the window.** Twilio needs a Content resource for them. MessageGate creates one per form (`mg_window_…`), without message text, and uses it for every message of that form.
- **Several numbers.** Connect every WhatsApp number whose messages point to MessageGate; the number that was written to decides, not the webhook URL. A deactivated account still receives. Messages to a number that is not connected are ignored with a warning in the log. With a Messaging Service that holds several WhatsApp senders, Twilio picks the sender, so enter the number instead.
- **Contacts.** Twilio passes on usernames and business-scoped user IDs like Meta, and `STOP` revokes consent for WhatsApp. A marketing stop (`MARKETING_STOPPED`) ends when Meta reports that the contact allows them again, or when you revoke the WhatsApp consent and grant it again. Twilio does not report that somebody allows marketing messages again.

### Set up from code

`accounts.define`, `settings.update` and `templates.define` describe the setup in code. Call them in `bootstrap` of the app (`src/index.js`); the tables exist by then. They can run at every start and in several processes at once: one process does the work, the others wait and find it done. If nothing differs, nothing is written and no provider is called, and templates keep their approval.

```js
module.exports = {
  async bootstrap({ strapi }) {
    const mg = strapi.plugin('magic-messagegate');

    // Credentials come from the environment, never from the repository.
    if (process.env.TWILIO_AUTH_TOKEN) {
      const sms = await mg.service('accounts').define({
        channel: 'sms',
        provider: 'twilio',
        name: 'Shop SMS',
        config: {
          accountSid: process.env.TWILIO_ACCOUNT_SID,
          authToken: process.env.TWILIO_AUTH_TOKEN,
          from: process.env.TWILIO_SMS_NUMBER,
        },
      });
      await mg.service('accounts').define({
        channel: 'whatsapp',
        provider: 'twilio',
        name: 'Shop WhatsApp',
        loginFrom: sms.account.id, // same Twilio login
        config: { from: process.env.TWILIO_WHATSAPP_NUMBER },
      });
    }

    await mg.service('settings').update({
      routing: { defaultChain: ['whatsapp', 'sms'] },
    });

    const { change, submissions } = await mg.service('templates').define({
      key: 'appointment_reminder',
      language: 'en',
      name: 'Appointment reminder',
      channels: ['whatsapp', 'sms'],
      message: {
        text: 'Hello {{first_name}}, your appointment is tomorrow at {{time}}. Does it still suit you?',
        answers: {
          kind: 'buttons',
          options: [
            { title: 'Yes', payload: 'yes' },
            { title: 'No', payload: 'no' },
          ],
        },
      },
      variables: [
        { name: 'first_name', example: 'Anna' },
        { name: 'time', example: '14:30' },
      ],
      submit: true, // hand it in for approval
    });
    for (const { ok, channel, code, reason } of submissions)
      if (!ok) strapi.log.warn(`Template not submitted on ${channel}: ${reason || code}`);
  },
};
```

- **What identifies a thing.** A template: `key` and `language`. An account: `channel`, `provider` and `name`, so another name connects another account. Nothing is ever deleted because the code no longer names it.
- **Code wins for what it names.** A field in the call replaces what an admin changed at the next start; a field you leave out stays as it is, and a channel an admin switched off stays off. `overwrite: false` on a template creates it once and then leaves it to the admins.
- **Account `config`.** `undefined` keeps the stored value, so a missing environment variable never deletes a secret. `null` removes an optional value. For Twilio, `from` and `messagingServiceSid` are alternatives: naming one replaces the other. `limits` is replaced as a whole. Give only one account per channel `isDefault: true`.
- **`message`** has the fields described under "Messages for all channels". For something only one channel offers, use `templates.create` with that channel.
- **`submit`** is `true` or a list of account ids. It hands the template in at each provider that doesn't have it yet, and creates RCS cards at Twilio. A refusal is in `submissions` (`{ channel, accountId, ok, code, reason }`) and in the log, and doesn't throw. A rejected or paused template isn't handed in again by itself; change its text or call `templates.submit(id, accountId)`. A provider that approved the template or still reviews it is left alone (`submissions` is empty).
- **`test`** (default `true`) tests an account that is new or failing, has other credentials, or whose provider doesn't have the current webhook address yet, and registers the webhook. The result is in `test: { ok, code, info }`, or `null` when there was nothing to test. A failed test or webhook is logged, doesn't throw, and is tried again at the next start.
- **Invalid input throws** `CONFIG_INVALID`, `INVALID_REQUEST` or `WEBHOOK_URL_INVALID` with `details.field`. In `bootstrap` that stops Strapi, so call `accounts.define` only when its environment variables are set.
- **`settings.update`** merges groups such as `routing` or `lookup` one level deep and replaces lists.

| `provider` | `channel`                | `config`                                                                                                                              |
| ---------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `meta`     | `whatsapp`               | `accessToken`, `phoneNumberId`, `wabaId`, `appSecret`; optional `appId`, `graphVersion`                                               |
| `telegram` | `telegram`               | `botToken`                                                                                                                            |
| `seven`    | `sms`                    | `apiKey`, `signingKey`; optional `senderId`                                                                                           |
| `twilio`   | `sms`, `rcs`, `whatsapp` | `accountSid`, `authToken` (or `loginFrom` next to `config`) and `from` or `messagingServiceSid`; optional `apiKeySid`, `apiKeySecret` |

### Attachments

| Source        | Fields                          | Checks                                                                                                                                                 |
| ------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| media library | `{ fileId, filename? }`         | file exists, MIME allow-list, first bytes match the type (local files), public URL = `publicUrl` + file URL                                            |
| URL           | `{ url, mimeType?, filename? }` | `https:` only, no credentials, port 443, no local, private, loopback, link-local or CGNAT host; type from `mimeType` or the extension; they must match |

Allowed types: `image/jpeg`, `image/png`, `application/pdf`, `video/mp4`. An attachment can go out without `text`; SMS then contains only the link. How each channel carries the file:

| Channel  | Carries                                                                                                                                                                          | Limit                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| WhatsApp | free text → image, video or document message with caption (≤ 1024; through Twilio only with images); template → header media (needs an IMAGE/VIDEO/DOCUMENT header of that kind) | image 5 MB, video 16 MB, PDF 100 MB (16 MB through Twilio) |
| RCS      | `MediaUrl` (Twilio builds a rich card with the text); not combinable with a Content template                                                                                     | 16 MB (5 MB with `twilioFallback`)                         |
| Telegram | `sendPhoto` (JPEG/PNG) or `sendDocument` (PDF) by URL with the text as caption (≤ 1024); other files or longer text → signed link                                                | photo 5 MB, PDF 20 MB                                      |
| SMS      | a signed, expiring download link appended to the text                                                                                                                            | –                                                          |

A channel that cannot carry the file is skipped (`ATTACHMENT_TOO_LARGE`, `ATTACHMENT_TYPE_NOT_ALLOWED`, `ATTACHMENT_UNSUPPORTED`). Only a reference (file id or URL, name, type) is stored, encrypted; never the file. Signed links look like `https://<publicUrl>/api/magic-messagegate/files/<id>.<expiry>.<HMAC>`, are valid `attachments.linkTtlHours` (72) and are rate limited per IP; every invalid, expired or tampered link answers the same `404`. Media-library files on a remote upload provider (S3, …) and URL attachments are answered with a redirect to their public URL; local files are streamed as downloads (`Content-Disposition: attachment`, `nosniff`, sandbox CSP).

WhatsApp media templates: the header's `fileId` is uploaded as the sample with Meta's Resumable Upload API on submit (`example.header_handle`; needs the Meta app id from the account config `appId` or `providers.meta.embeddedSignup.appId`), and it is the default header media at send time; a message `attachment` replaces it.

### Variables in WhatsApp buttons

- **URL buttons:** Meta lets one variable sit at the **end** of an approved URL, for example `https://shop.example/track/{{order_id}}`. MessageGate sends only the value; WhatsApp appends it to the approved URL. The value must be the URL suffix (`A-10423`), never a full URL. Only the first placeholder of a URL button is used.
- **Copy-code buttons:** set `variable` on the button (the value is cut to 15 characters, Meta's limit) or a fixed `value`.
- **Phone buttons:** `PHONE_NUMBER` with a fixed `phone` in E.164; Meta allows no variable there.
- **Quick-reply buttons:** set a fixed `payload`; it comes back as `buttonPayload` of the inbound message when the customer taps it.
- Body, header and button variables all come from the same `variables` object.

### Dry run

`send(input, { dryRun: true })`, `messages.preview(input)` and `POST /messages` with `"dryRun": true` validate, resolve the route and render the payload of the channel that would be used. Nothing is queued, no contact is created, no provider is called and no paid lookup runs (cached HLR results are used).

```json
{
  "dryRun": true,
  "valid": true,
  "errors": [],
  "chain": ["rcs", "whatsapp", "telegram", "sms"],
  "steps": [
    { "channel": "rcs", "eligible": true, "attachmentMode": "media" },
    { "channel": "whatsapp", "eligible": false, "code": "NO_CONSENT" },
    { "channel": "telegram", "eligible": false, "code": "NOT_LINKED" },
    { "channel": "sms", "eligible": true }
  ],
  "channel": "rcs",
  "account": { "id": "x8…", "provider": "twilio", "name": "RCS Shop" },
  "to": "+491•••89",
  "payload": { "kind": "rcs", "text": "Hallo Anna …", "mediaUrl": "https://…" },
  "preview": "Hallo Anna …",
  "attachment": { "source": "library", "mimeType": "application/pdf", "filename": "invoice.pdf", "size": 12800 }
}
```

`errors` is `[{ code, field? }]` (for example `INVALID_REQUEST` with `field`, `MISSING_VARIABLE`, `NO_CONSENT`, `NUMBER_INACTIVE`); `valid` is false when there are errors. SMS links show as `…/files/<signed-link>`. Secrets never appear.

## Content API (for other services)

Base path `/api/magic-messagegate`. Authenticate with a Strapi API token (`Authorization: Bearer <token>`) that has the MessageGate permissions. Bodies may be wrapped in `{ "data": … }`.

| Method | Path                        | Body / query                                                                                                           | Success                                                                                                                           |
| ------ | --------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/messages`                 | `send` input, optional `"dryRun": true`                                                                                | `202 { data: { id, status, channel, duplicate: false } }`, replay `200 … duplicate: true`, dry run `200 { data: dry-run result }` |
| GET    | `/messages/:id`             | –                                                                                                                      | `200 { data: { id, status, channel, templateKey, errorCode, sentAt, deliveredAt, readAt, failedAt, timeline, fallbacks } }`       |
| GET    | `/messages`                 | `page, pageSize (≤ 100), status, channel, template, contactId, phone, replied` (`true`/`false`), `from, to` (epoch ms) | `200 { data: { results: log entry[], pagination } }` (see "Message log")                                                          |
| GET    | `/messages/:id/replies`     | –                                                                                                                      | `200 { data: { message: log entry, replies: inbound DTO[] } }`, oldest reply first, at most 100                                   |
| POST   | `/consent`                  | `{ phone, channel, status: 'granted'\|'revoked', userId? }`                                                            | `200 { data: { contactId, channel, status } }`                                                                                    |
| POST   | `/telegram-link`            | `{ phone }`                                                                                                            | `200 { data: { url, token, expiresInMinutes } }`                                                                                  |
| POST   | `/lookup`                   | `{ phone, remote?, hlr?, rcs? }`                                                                                       | `200 { data: lookup result }`                                                                                                     |
| POST   | `/capabilities`             | `{ phone }`                                                                                                            | `200 { data: { valid, e164, type, active, whatsapp, rcs, telegramLinked, checkedAt } }`                                           |
| POST   | `/templates/render`         | `{ template, channel, language?, variables? }`                                                                         | `200 { data: { templateId, key, language, channel, approvalStatus, preview, payload, sms? } }`                                    |
| GET    | `/templates`                | `channel, status, search`                                                                                              | `200 { data: template[] }`                                                                                                        |
| GET    | `/templates/:id`            | –                                                                                                                      | `200 { data: template }`                                                                                                          |
| PUT    | `/templates/:key/:language` | `templates.define` input without `key` and `language`                                                                  | `201` (created) or `200` with `{ data: { change, template, submissions } }`                                                       |
| POST   | `/templates/:id/submit`     | `{ accountId? }`                                                                                                       | `200 { data: { template, submissions } }`                                                                                         |
| GET    | `/inbound`                  | `page, pageSize, channel, kind, contactId, replyTo, processed, from, to`                                               | `200 { data: { results: inbound DTO[], pagination } }`                                                                            |
| GET    | `/inbound/:id`              | –                                                                                                                      | `200 { data: inbound DTO }`                                                                                                       |
| POST   | `/inbound/:id/processed`    | –                                                                                                                      | `200 { data: { id, processedAt, alreadyProcessed } }`                                                                             |
| GET    | `/inbound/:id/media`        | `?as=base64` (default: the file as a download)                                                                         | the file (`Content-Disposition: attachment`, `nosniff`) or `200 { data: { data, mime, size, filename, caption } }`                |
| POST   | `/inbound/:id/media-url`    | `{ ttlSeconds? }` (30–3600)                                                                                            | `200 { data: { url, expiresAt } }`                                                                                                |
| POST   | `/inbound/:id/reply`        | `text` (+ `buttons`) or `template` + `variables`, `attachment`, `idempotencyKey`, `dryRun`                             | `202` like `/messages`                                                                                                            |
| GET    | `/conversations/:contactId` | `limit` (≤ 200), `since`, `until`, `includeMedia`                                                                      | `200 { data: { contactId, items, hasMore } }`                                                                                     |
| POST   | `/sandbox/inbound`          | `simulateInbound` input                                                                                                | `201 { data: inbound DTO }`; `403 SANDBOX_ONLY` outside sandbox mode                                                              |
| GET    | `/files/:token`             | – (public, signed)                                                                                                     | the file or a redirect; `404` for anything invalid                                                                                |

The inbound routes (`/inbound…`, `/conversations…`, `/sandbox/inbound`) return message text and files, so they belong to a separate controller (`inbound-api`): a custom API token only gets them when those permissions are ticked, and send-only tokens cannot read replies. The message log (`GET /messages`, `GET /messages/:id/replies`) returns numbers and texts and is a third controller (`log-api`) for the same reason.

The routes that list, describe and submit templates belong to the controller `template-api`, so a custom token needs those permissions too. `submit` in the body of `PUT` also needs the permission for `submit`, otherwise the answer is `403`. A token with full access has them all. Accounts and settings have no Content API routes, because they hold credentials; set them in the admin or from server code.

Rate limits (shared across all processes, per token): `rateLimits.sendPerMinute` (600) for `/messages`, `/templates/render` and replies, `rateLimits.templatesPerMinute` (60) for the other `/templates` routes, `rateLimits.lookupPerMinute` (30) for `/lookup` and `/capabilities`, `rateLimits.inboundPerMinute` (300) for the inbound routes and the message log, `rateLimits.downloadPerMinute` (60, per IP) for `/files`. Over the limit: `429` with `Retry-After: 60` and code `RATE_LIMITED`.

```bash
curl -X POST https://cms.example.com/api/magic-messagegate/messages \
  -H "Authorization: Bearer $STRAPI_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"data":{"to":"+4915123456789","template":"order_shipped","language":"de","variables":{"first_name":"Anna","order_id":"A-10423"},"idempotencyKey":"order-shipped-A-10423"}}'
```

Errors use Strapi's error shape:

```json
{
  "data": null,
  "error": { "status": 409, "name": "ConflictError", "message": "…", "details": { "code": "NO_CONSENT" } }
}
```

## Message detail and statuses

`timeline` is a list of `{ type, code, at }` (epoch ms), `fallbacks` a list of `{ id, channel, status }` with all messages that took over, in order. The type `not-delivered` means that the time limit passed; the status of the message itself stays `sent` until its provider reports something. The type `no-next-channel` means that none of the remaining channels could take over; `skipped` names each of them with `code` and, for a wrong or missing value, `field`. `takenOver` is true while another channel carries the message, so sending it again could reach the contact twice.

| Status      | Meaning                                                                                                                                                                                                                                                                                                                                                                              | Terminal |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| `queued`    | waiting for the worker (also between retries)                                                                                                                                                                                                                                                                                                                                        | no       |
| `held`      | WhatsApp only: Meta accepted the template message but holds it (template pacing; `errorCode` `META_HELD_FOR_QUALITY_ASSESSMENT` or `META_PAUSED`). Not sent yet, not failed: the status webhook moves it to `sent`/`delivered`/`read` (timeline event `released`) or to `failed` with `META_132015` when Meta drops it, which then runs the fallback chain. Never resend it yourself | no       |
| `sent`      | the provider accepted it                                                                                                                                                                                                                                                                                                                                                             | no       |
| `delivered` | the provider reported delivery to the phone                                                                                                                                                                                                                                                                                                                                          | no       |
| `read`      | the recipient opened it (WhatsApp and RCS, only with read receipts on)                                                                                                                                                                                                                                                                                                               | yes      |
| `failed`    | not delivered (`errorCode`, e.g. `META_131026`, `TWILIO_63036`); the fallback chain may continue                                                                                                                                                                                                                                                                                     | yes      |
| `uncertain` | the outcome is unknown (timeout after the request was written); never resent automatically                                                                                                                                                                                                                                                                                           | yes      |
| `expired`   | `notAfter` passed before it could be sent                                                                                                                                                                                                                                                                                                                                            | yes      |
| `discarded` | cancelled by an admin or `cancel(id)`                                                                                                                                                                                                                                                                                                                                                | yes      |

Statuses only move forward: a late `delivered` after `read` is ignored. Retries: first try plus up to 3 retries after about 1, 5 and 15 minutes (±20 %), only when the provider provably did not accept the message. The send payload is removed once a message is delivered; the text for the log is stored separately (see "Message log").

## Message log

One entry per message: who got it, through which account, what it said and whether the contact answered.

```json
{
  "id": "k3j9…",
  "status": "delivered",
  "channel": "whatsapp",
  "templateKey": "appointment_reminder",
  "recipient": { "contactId": "p7x2…", "phone": "+4915123456789", "waHandle": null },
  "account": {
    "id": "a1b2…",
    "name": "Shop WhatsApp",
    "provider": "meta",
    "channel": "whatsapp",
    "sender": null
  },
  "text": "Hello Anna, a reminder of your appointment tomorrow at 14:30.",
  "buttons": ["Confirm", "Cancel"],
  "attachment": null,
  "replies": { "count": 1, "lastAt": 1800000000000 },
  "errorCode": null,
  "source": "service",
  "metadata": null,
  "createdAt": 1799990000000,
  "sentAt": 1799990001000,
  "deliveredAt": 1799990002000,
  "readAt": null,
  "failedAt": null
}
```

- This is the Content API shape. The service (`messages.list`, `messages.get`) has the same data with the text under `content: { text, buttons, attachment }`, the contact id as `recipient.id` and `phoneMasked`; `phone` is only there with `{ revealPhone: true }`. `messages.get` adds `timeline`, `fallbacks` and `replies.items` (inbound DTOs, oldest first; leave them out with `withReplies: false`).
- `replied: false` lists messages that went out and have no reply; messages that were never sent are not in it.
- `text` is `null` when nothing was kept: `retention.storeText` is off, `logText: false`, a one-time code (template category `AUTHENTICATION`, a key such as `login_code`, a variable such as `code`, `otp`, `pin`, `password`; name a voucher variable `voucher_code`), a discarded message, or a message from before 1.5.
- Texts are encrypted at rest and deleted with the message (`retention.messageDays`, 90) or with the contact (GDPR erasure). The GDPR export contains them.
- `GET /messages/:id` stays without numbers and texts, so send-only tokens can poll statuses.

## Lookup result

```json
{
  "valid": true,
  "e164": "+4915123456789",
  "country": "DE",
  "type": "MOBILE",
  "mobile": true,
  "whatsapp": "unknown",
  "remote": null,
  "rcs": "unknown",
  "hlr": {
    "ok": true,
    "active": true,
    "valid": "valid",
    "reachable": "reachable",
    "ported": "assumed_not_ported",
    "roaming": "not_roaming",
    "network": "Example Mobile",
    "networkType": "mobile",
    "checkedAt": 1800000000000
  }
}
```

- `whatsapp`: `unknown`, `ok` (a message was delivered or the contact wrote on WhatsApp) or `unreachable` (Meta reported 131026 within the last 30 days; an inbound WhatsApp message or a delivery clears it, and after 30 days WhatsApp is tried again).
- `remote`: the cached Twilio line-type result when `remote` is on (the default) and the Twilio lookup is configured, otherwise `null`.
- `rcs` (with `rcs: true`): `unknown`, `capable` (an RCS message was delivered) or `not_capable` (Twilio 63036 within the last 72 hours).
- `hlr` (with `hlr: true`): seven.io HLR (`GET /api/lookup/hlr`). `active` is `true` (assigned; `reachable`, or `absent` = switched off), `false` (`not_valid` or `bad_number`) or `null` (unknown). Paid; cached for `lookup.cacheDays` (30) in the database; counts against `lookup.monthlyBudget` together with Twilio lookups. `LOOKUP_DISABLED` when HLR is not configured.
- `capabilities(phone)` returns the free summary `{ valid, e164, type, active, whatsapp, rcs, telegramLinked, checkedAt }` from cached results only.

`lookup.blockInactiveNumbers` (off by default) makes every send on a phone channel run the HLR check first (cached; paid only when not cached): a number with `active: false` fails at once with `NUMBER_INACTIVE` and costs no message. A check that fails or a used-up budget never blocks a send.

## Inbound messages

Every message a contact sends (WhatsApp, RCS, Telegram, SMS) is stored once and announced once:

WhatsApp users who use a username may arrive without a phone number (Meta omits `from` since April 2026). MessageGate then stores the contact by its business-scoped user ID (BSUID, encrypted, `contact.phoneMasked: null`, `contact.waHandle` such as `@name`), and replies to it go out with Meta's `recipient` field. Such a contact cannot get SMS, RCS or WhatsApp authentication templates (`PHONE_REQUIRED`). Meta's `system` messages (`user_changed_number`, `user_changed_user_id`) update the contact and are not stored as inbound messages.

```js
strapi
  .plugin('magic-messagegate')
  .service('inbound')
  .onReceived(async ({ inboundId, kind, buttonPayload }) => {
    // queue your own job here; keep the webhook fast
  });
```

Inbound DTO (`inbound.get`, `GET /inbound/:id`):

| Field                                 | Type                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                                  | inbound id                                                                                                                                                                                                                                                                                                                                                         |
| `channel`                             | `whatsapp` \| `rcs` \| `telegram` \| `sms`                                                                                                                                                                                                                                                                                                                         |
| `kind`                                | `text` \| `button` \| `media` \| `location` \| `other`                                                                                                                                                                                                                                                                                                             |
| `text`                                | decrypted text or caption, or `null`                                                                                                                                                                                                                                                                                                                               |
| `buttonPayload`                       | payload of the chosen answer: a tapped button (WhatsApp quick reply, reply button or list row, Telegram callback data, RCS suggested reply), a Telegram vote or a number typed by SMS; several answers joined with a comma (`mon,wed`); `null` for anything else                                                                                                   |
| `buttonTitle`                         | label of the chosen answer, several joined with a comma and a space, or `null`                                                                                                                                                                                                                                                                                     |
| `location`                            | `{ latitude, longitude, name?, address? }` or `null`                                                                                                                                                                                                                                                                                                               |
| `media`                               | `null` or `{ status, code, fileId, mime, size, filename, caption, duration }`                                                                                                                                                                                                                                                                                      |
| `replyTo`                             | id of the outbound message it answers, or `null`                                                                                                                                                                                                                                                                                                                   |
| `replyMatch`                          | how it was found: `quoted` (WhatsApp `context.id`, Telegram `reply_to_message`, button or vote, Twilio `OriginalRepliedMessageSid`) or `recent` (no reference: the last message sent to the contact on that channel within `inbound.replyWindowHours`, 72; on WhatsApp and Telegram from the same account); `null` without `replyTo` and for links from before 1.5 |
| `repliedMessage`                      | `{ id, templateKey, text, status, createdAt }` of that message, or `null`                                                                                                                                                                                                                                                                                          |
| `account`                             | the account that received it: `{ id, name, provider, channel, sender }`                                                                                                                                                                                                                                                                                            |
| `contactId`, `contact`                | contact id; `{ id, phoneMasked, userId }`, with `{ revealPhone: true }` in the service also `phone`                                                                                                                                                                                                                                                                |
| `receivedAt`, `processedAt`, `seenAt` | epoch ms or `null`                                                                                                                                                                                                                                                                                                                                                 |

Telegram messages are only stored for chats linked to a contact (bots cannot see phone numbers). An inline-keyboard press is answered (`answerCallbackQuery`) so the client stops its spinner.

### Inbound media

`media.status`: `pending` (download queued) → `ready`, or `failed` with `code`; `quarantined` while a registered scanner has not answered `clean`; `skipped` when `inboundMedia.storage` is `none`.

The download worker claims jobs with a lease (one process per file) and downloads only from the provider's own hosts with the account credentials: Meta `GET /{media-id}`, then the CDN URL with the bearer token; Telegram `getFile`, then `api.telegram.org/file/bot…`; Twilio the account's `MediaUrl` on `api.twilio.com` with basic auth and one redirect to Twilio's media hosts without credentials. It retries after 1, 5, 15 and 60 minutes until the provider's window ends (Meta media ids expire after 7 days; Telegram: 24 hours; Twilio: 7 days), and then:

1. stops at `inboundMedia.maxMb` (25) **while streaming** (`MEDIA_TOO_LARGE`),
2. checks the type against `inboundMedia.allowedTypes` (JPEG, PNG and WebP images, PDF, Office documents, plain text, Ogg, MP3, M4A, AAC and AMR audio, MP4 and 3GP video; `MEDIA_TYPE_BLOCKED`),
3. checks the first bytes against the type (`MEDIA_TYPE_MISMATCH`),
4. removes EXIF (GPS, device) from JPEG and `eXIf` chunks from PNG; other formats keep their metadata,
5. runs the scanner registered with `inbound.onMediaScan` (`infected` → `MEDIA_INFECTED`; any other answer keeps the file in quarantine, not stored, and checks again after 5 minutes),
6. stores the file with a safe name in the media library folder **MessageGate inbound** through the upload plugin (local, S3, Cloudinary … all work) and records `fileId`.

Other codes: `MEDIA_EXPIRED` (the provider no longer has it), `MEDIA_HOST_REFUSED` (the provider pointed to a host outside its own), `MEDIA_FETCH_FAILED`, `MEDIA_STORAGE_FAILED`. With the local upload provider, media library files are reachable by their (unguessable) URL like every other upload; use a private bucket provider if that is not acceptable. Files are deleted together with the inbound message (retention, GDPR erasure).

### Access inbound messages and files from your code

1. `onReceived` (the `messagegate.message.received` event) gives you the `inboundId`, `kind` and `buttonPayload`.
2. `inbound.get(inboundId)` returns the decrypted text, button, location and media metadata.
3. For media, wait for `messagegate.media.ready` (or check `media.status`), then call `inbound.getMedia(inboundId, { as: 'buffer' | 'stream' | 'base64' })`, or `inbound.createMediaUrl(inboundId, { ttlSeconds: 300 })` for a service that fetches files by URL. Anyone holding that URL can download the file until it expires; keep the TTL short and do not log it.
4. `conversations.history({ inboundId })` gives the context: inbound and outbound items `{ direction, id, channel, kind, text, buttonPayload, buttonTitle, location, media, status, replyTo, at, templateKey, buttons, attachment, errorCode }`. `text` of a sent message is `null` when it was not kept (one-time codes, `logText: false`, storing switched off). When `hasMore` is true, get the page before with `until: items[0].at`; both limits are inclusive, so drop items you already have by `id`.
5. Answer with `messages.reply(inboundId, { text })` (WhatsApp: only within 24 hours of the customer's last message, otherwise `WINDOW_CLOSED`; use `{ template, variables }`), then call `inbound.markProcessed(inboundId)`.

The data can be passed to any processing of your own; MessageGate does not process it further. Check consent and your privacy notice before you forward message text or files to third parties.

## Sandbox (tests and CI)

```js
// config/env/test/plugins.js
const { sandboxConfig } = require('strapi-plugin-magic-messagegate/testing');

module.exports = {
  'magic-messagegate': { enabled: true, config: sandboxConfig({ encryptionKey: 'test-key-at-least-16' }) },
};
```

`providers.mode: 'sandbox'` replaces every provider with an in-process fake: no network, no cost. Accounts still need format-valid credentials. Each send is accepted and its statuses are applied at once through the normal webhook path, decided by the recipient:

| `SANDBOX_NUMBERS.` | Number           | Outcome                                                                                    |
| ------------------ | ---------------- | ------------------------------------------------------------------------------------------ |
| `delivered`        | `+4915550000001` | delivered (also every number not listed here)                                              |
| `read`             | `+4915550000002` | delivered, then read (WhatsApp and RCS)                                                    |
| `notOnWhatsApp`    | `+4915550000003` | WhatsApp fails `META_131026`, the next channel delivers                                    |
| `rcsNotCapable`    | `+4915550000004` | RCS fails `TWILIO_63036`, the next channel delivers                                        |
| `undelivered`      | `+4915550000005` | accepted, then failed on every channel                                                     |
| `rejected`         | `+4915550000006` | refused at send time (`SANDBOX_REJECTED`)                                                  |
| `uncertain`        | `+4915550000007` | timeout after the request was written (`uncertain`)                                        |
| `inactive`         | `+4915550000008` | HLR `active: false` (`NUMBER_INACTIVE` with `blockInactiveNumbers`)                        |
| `held`             | `+4915550000009` | WhatsApp: `held` (`META_HELD_FOR_QUALITY_ASSESSMENT`), no webhook follows                  |
| `noReceipt`        | `+4915550000010` | accepted on every channel, no delivery report (for the time limit before the next channel) |

Telegram sends end as `sent`. Templates submitted to Meta or Twilio are approved at once. A WhatsApp account at Twilio reports Twilio's codes (`TWILIO_63024` instead of `META_131026`, `TWILIO_63049` instead of a held message). `sandbox.simulateInbound({ to | contactId, channel?, text?, buttonPayload?, buttonTitle?, replyTo?, location?, media?: { mime, size?, filename?, caption?, duration?, expired?, mismatch? }, providerMessageId? })` stores an inbound message (the same `providerMessageId` twice returns `{ duplicate: true }`; `{ channel: 'sms', text: '2' }` counts as the second answer of the last question) and generates a synthetic file of the given type and size for the media path. `strapi-plugin-magic-messagegate/testing` exports `SANDBOX_NUMBERS`, `sandboxConfig(extra)`, `drain(strapi)` and `signDelivery(secret, timestamp, body)`. A warning is logged at startup in sandbox mode.

## Outgoing webhook

Settings → Outgoing webhook: an https URL (public host, no redirects; checked again before every delivery) and the events to forward: `message.received`, `message.status` (held, sent, delivered, read, failed, uncertain, expired), `media.ready`, `media.failed`. **Create signing secret** shows the secret once.

Each delivery is a POST with the JSON body `{ id, event, data, at }` (`data` is the event payload: ids, channel, status, codes; never phone numbers or text) and the headers `X-MessageGate-Event`, `X-MessageGate-Delivery`, `X-MessageGate-Timestamp` (unix seconds) and `X-MessageGate-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>`. A `2xx` answer ends it; otherwise it is retried after 1, 5 and 15 minutes, 1 and 6 hours (6 tries). Deliveries are rows claimed with a lease, so each one is sent by one process. Settings changes reach every process within about 3 seconds; events in that time use the previous settings. Verify like this:

```js
const crypto = require('node:crypto');

function verifyMessageGate(rawBody, headers, secret, toleranceSeconds = 300) {
  const timestamp = headers['x-messagegate-timestamp'];
  const signature = String(headers['x-messagegate-signature'] || '');
  if (!/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSeconds) return false;
  const expected = `v1=${crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
  return signature.length === expected.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}
```

Use the delivery id to ignore repeats.

## Events (`strapi.eventHub`)

No phone numbers, names or message text in any payload. Every event is emitted by exactly one process.

| Event                                 | Payload                                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `messagegate.message.queued`          | `{ messageId, channel, templateKey, status, code?, at }`                                                |
| `messagegate.message.sent`            | same                                                                                                    |
| `messagegate.message.delivered`       | same                                                                                                    |
| `messagegate.message.read`            | same                                                                                                    |
| `messagegate.message.failed`          | same, `code` set                                                                                        |
| `messagegate.message.uncertain`       | same, `code` set                                                                                        |
| `messagegate.message.held`            | same, `code` `META_HELD_FOR_QUALITY_ASSESSMENT` or `META_PAUSED` (Meta template pacing)                 |
| `messagegate.message.expired`         | same, `code: 'DEADLINE_PASSED'`                                                                         |
| `messagegate.message.discarded`       | same                                                                                                    |
| `messagegate.message.fallback`        | `{ messageId, channel, templateKey, status: 'fallback', code, at }` (`channel` = next channel)          |
| `messagegate.message.received`        | `{ inboundId, contactId, channel, replyTo, replyMatch?, kind, buttonPayload?, media?: { status }, at }` |
| `messagegate.media.ready`             | `{ inboundId, fileId, mime, size, at }` (`fileId` is the media library id)                              |
| `messagegate.media.failed`            | `{ inboundId, code, at }`                                                                               |
| `messagegate.contact.opted-out`       | `{ channel, at }`: opt-out keyword, `/stop`, Twilio `OptOutType=STOP`, Twilio 21610, seven.io 407004    |
| `messagegate.contact.unreachable`     | `{ channel: 'whatsapp', at }`                                                                           |
| `messagegate.template.status-changed` | `{ name, language, status, at }`, plus `provider: 'twilio'` for a copy at Twilio                        |

```js
strapi.eventHub.on('messagegate.message.read', ({ messageId, templateKey }) => {
  /* … */
});
```

## Error codes

| Code                          | HTTP | When                                                                                                               |
| ----------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------ |
| `INVALID_REQUEST`             | 400  | body does not match the schema                                                                                     |
| `INVALID_PHONE`               | 400  | not a valid mobile number                                                                                          |
| `MISSING_VARIABLE`            | 400  | a required template variable is missing (`details.field`)                                                          |
| `INVALID_VARIABLE`            | 400  | a variable is too long or unknown, or the rendered Telegram text is too long                                       |
| `CONFIG_INVALID`              | 400  | account, template or settings configuration is invalid (`details.field`)                                           |
| `ATTACHMENT_TYPE_NOT_ALLOWED` | 400  | the file type is not on the allow-list                                                                             |
| `ATTACHMENT_TYPE_MISMATCH`    | 400  | the bytes, name or declared type do not match                                                                      |
| `ATTACHMENT_URL_INVALID`      | 400  | not a public `https` URL (`details.reason`), or no `publicUrl` for a local file                                    |
| `ATTACHMENT_TOO_LARGE`        | 400  | larger than every channel in the chain allows                                                                      |
| `WEBHOOK_URL_INVALID`         | 400  | the outgoing webhook URL is not public `https`                                                                     |
| `INVALID_SIGNATURE`           | 401  | webhook signature check failed                                                                                     |
| `FORBIDDEN`                   | 403  | Content API without an API token, or a paid lookup without `contacts.manage`                                       |
| `SANDBOX_ONLY`                | 403  | sandbox route or service outside `providers.mode: 'sandbox'`                                                       |
| `NOT_FOUND`                   | 404  | unknown message, inbound message, contact, template or account                                                     |
| `UNKNOWN_TEMPLATE`            | 404  | no active template with this key for the channel                                                                   |
| `ATTACHMENT_NOT_FOUND`        | 404  | the media library file does not exist                                                                              |
| `TEMPLATE_NOT_APPROVED`       | 409  | WhatsApp template not approved by Meta yet (or not for this account), or RCS card not created on Twilio            |
| `NO_CONSENT`                  | 409  | no granted consent for the channel                                                                                 |
| `SUPPRESSED`                  | 409  | contact suppressed (opted out, blocked the bot, not on WhatsApp in the last 30 days, 130403)                       |
| `WINDOW_CLOSED`               | 409  | free text outside the 24-hour WhatsApp window (use a template)                                                     |
| `NO_ACCOUNT`                  | 409  | no active account for the channel                                                                                  |
| `NO_ROUTE`                    | 409  | no channel in the chain can reach the contact                                                                      |
| `NOT_LINKED`                  | 409  | contact has not linked Telegram                                                                                    |
| `RCS_NOT_CAPABLE`             | 409  | the number cannot receive RCS (learned from Twilio 63036)                                                          |
| `PHONE_REQUIRED`              | 409  | WhatsApp authentication template to a contact known only by its WhatsApp user ID                                   |
| `MARKETING_STOPPED`           | 409  | WhatsApp marketing template to a contact who stopped marketing messages (Meta 131050, Twilio 63033 or 63050)       |
| `NUMBER_INACTIVE`             | 409  | HLR says the number is not assigned (`lookup.blockInactiveNumbers`)                                                |
| `ATTACHMENT_UNSUPPORTED`      | 409  | no channel in the chain can carry the attachment, or not together with the text (`details.reason: 'caption'`)      |
| `MEDIA_NOT_READY`             | 409  | inbound file pending, quarantined or failed (`details.status`, `details.code`)                                     |
| `MEDIA_NOT_STORED`            | 409  | inbound files are not stored (`inboundMedia.storage: 'none'`)                                                      |
| `DEADLINE_PASSED`             | 409  | `notAfter` has passed                                                                                              |
| `STATE_CHANGED`               | 409  | the message changed meanwhile (retry/discard race)                                                                 |
| `CONFIRMATION_REQUIRED`       | 409  | retrying without `confirmDuplicateRisk` a message that is `uncertain` or that another channel took over            |
| `PAYLOAD_PURGED`              | 409  | the message content was already removed by retention                                                               |
| `LOOKUP_DISABLED`             | 409  | paid lookup (Twilio or HLR) not configured                                                                         |
| `EMBEDDED_SIGNUP_DISABLED`    | 409  | Meta Embedded Signup not configured on the server                                                                  |
| `AUTH_TEMPLATE_FROM_META`     | 409  | WhatsApp authentication templates come from WhatsApp Manager or the Twilio Console ("Sync templates")              |
| `RATE_LIMITED`                | 429  | too many requests                                                                                                  |
| `LOOKUP_BUDGET_EXCEEDED`      | 429  | monthly lookup budget used up                                                                                      |
| `PROVIDER_ERROR`              | 502  | the provider rejected an admin action (template submit, sample upload, account test); `details.reason` is its code |

Provider error codes in `errorCode` and timelines are prefixed: `META_131026`, `TG_403`, `SEVEN_…`, `TWILIO_63036`, plus `TIMEOUT`, `LEASE_EXPIRED_DURING_SEND`, `DEADLINE_PASSED`, `SANDBOX_REJECTED`. Inbound media codes are listed under "Inbound media".

## Webhooks (configured by the owner, not called by apps)

`GET|POST /api/magic-messagegate/webhooks/:provider/:path`, where `:path` is a random id per account shown in the admin (Meta app-level URL: `/webhooks/meta/app`). Every POST must carry the provider signature (`X-Hub-Signature-256`, `X-Telegram-Bot-Api-Secret-Token`, seven.io `X-Signature`, `X-Twilio-Signature`); otherwise `401` without detail. Events are deduplicated (inbound messages by provider message id), and Meta retries for up to 7 days, so `retention.receiptDays` is at least 7. Meta webhook bodies may be up to 3 MB (other providers: 512 KB), and requests with a valid signature do not count against `rateLimits.webhookPerMinute`. Subscribe the Meta app to `messages`, `message_template_status_update` and `user_preferences` (marketing stop and resume). Telegram webhooks are registered for `message`, `callback_query` and `poll_answer` updates; run **Test connection** once on a Telegram account that was connected before 1.7 so votes arrive (the account DTO's `receivesPolls` says whether they do; until then a poll is sent as buttons). seven.io webhooks are registered on **Test** as well (`dlr` and `sms_mo`, request method JSON, idempotent; needs a public https URL); the account DTO's `webhookRegistration` is `{ status: 'registered' | 'failed' | 'skipped' | 'removed', code, at, events, managed, conflict }` (`managed` = hooks MessageGate created, `conflict` = a non-JSON hook for the same URL exists), and `DELETE /magic-messagegate/accounts/:id/webhook` (admin, `accounts.manage`) deletes only the hooks MessageGate created.
