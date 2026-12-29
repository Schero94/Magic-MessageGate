<p align="center"><img src="https://schero94.github.io/Magic-MessageGate/img/icon-128.png" width="96" height="96" alt="Magic MessageGate icon" /></p>

# Magic MessageGate

**WhatsApp, RCS, Telegram and SMS for Strapi 5: send templates and files, receive replies, buttons and photos, track delivery, fall back automatically.**

[![npm version](https://img.shields.io/npm/v/strapi-plugin-magic-messagegate.svg)](https://www.npmjs.com/package/strapi-plugin-magic-messagegate)
[![npm downloads](https://img.shields.io/npm/dm/strapi-plugin-magic-messagegate.svg)](https://www.npmjs.com/package/strapi-plugin-magic-messagegate)
[![CI build status](https://img.shields.io/github/actions/workflow/status/Schero94/Magic-MessageGate/release.yml?branch=main&label=CI&logo=github)](https://github.com/Schero94/Magic-MessageGate/actions/workflows/release.yml?query=branch%3Amain)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/Schero94/Magic-MessageGate/blob/main/LICENSE)
[![Strapi 5.38+](https://img.shields.io/badge/Strapi-5.38%2B-4945FF.svg)](https://github.com/Schero94/Magic-MessageGate#quick-start)
[![Documentation site](https://img.shields.io/badge/docs-project%20site-6d4aff.svg)](https://schero94.github.io/Magic-MessageGate/)

Send a template from your Strapi code, or from any other service, with one call. MessageGate picks the channel, fills in the variables, sends the message exactly once, follows it from _sent_ to _delivered_ to _read_, and falls back to RCS and SMS when WhatsApp can't reach the number. Replies come back as events with their text, button and files, so your code can answer them. It only uses the official provider APIs, so there is no WhatsApp Web session that can get your number banned.

**send → receive → process → automate**: `messages.send` → `messagegate.message.received` → `inbound.get` / `inbound.getMedia` / `conversations.history` → `messages.reply` → `inbound.markProcessed`.

![Message details with the sent text, its delivery status and the replies with their number](https://schero94.github.io/Magic-MessageGate/img/message-replies.png)

## Features

- **Four channels, one API.** WhatsApp through Meta's Cloud API, RCS through Twilio, Telegram through the Bot API, SMS through seven.io or Twilio. No vendor SDKs; each provider is a small HTTPS client.
- **Templates with variables and buttons.** Start from a ready text (order shipped, appointment, payment, pickup, feedback) in five languages or from an empty one, insert variables from a menu, add languages and channels under one key, send a test and copy the code. The editor has a live preview for WhatsApp, RCS rich cards, Telegram and SMS (including the SMS part count). WhatsApp templates (also with image, video or PDF headers) are submitted to Meta from Strapi; RCS cards become Twilio Content templates.
- **Attachments.** Send a PDF, image or video from the media library or a public https URL. WhatsApp, RCS and Telegram carry the file; SMS gets a short signed download link that expires.
- **A log of who got what.** The message list shows the number, the sent text, the status and whether the contact answered. Open a message to read the replies, each with the number it came from. Filter by number, reply, template, status, channel or date, export the result as CSV, or read the same log through the API.
- **Inbox.** Replies, button taps, photos, documents, voice notes and locations arrive as an exactly-once event. Files are downloaded, checked (size, type, content) and stored in the media library. Answer from code, or in the admin inbox, which works like a messenger: conversations on the left, the chat with delivery ticks on the right.
- **Testable.** A dry run shows the route and the rendered message without sending; a sandbox mode with magic test numbers runs your app tests without network or cost.
- **Exactly once.** A durable outbox in your database. Each message is sent once, also with several Strapi processes, and the same `idempotencyKey` never sends twice.
- **Delivery and read tracking.** Every message has a timeline: queued → sent → delivered → read, or failed with a reason in plain language.
- **Fallback chain.** WhatsApp → RCS → SMS. A number that isn't on WhatsApp or can't receive RCS is remembered, so the next message skips that channel. E-mail through [Magic Mail](https://github.com/Schero94/Magic-Mail) is an opt-in last step and off by default; MessageGate never sends e-mail itself.
- **Routing rules.** Choose the channel order per template, tag or country.
- **Consent built in.** Consent per channel, STOP keywords (`STOP`, `STOPP`, `ABMELDEN`, `UNSUBSCRIBE`, editable), GDPR export and erasure per contact.
- **Number checks.** A free format check (valid, mobile or landline), plus optional paid checks with a shared cache and monthly budget: Twilio line type and seven.io HLR (is the number assigned?). Sends to unassigned numbers can stop before they cost anything.
- **Safe retries.** Retries after about 1, 5 and 15 minutes, only when the provider provably did not take the message. When the outcome is unknown, the message becomes _uncertain_ and an admin decides, instead of risking a duplicate.
- **An admin that looks like Strapi.** Built only from the Strapi Design System, in English, German, French, Spanish and Portuguese, light and dark, down to phone width.
- **Ready for several instances.** Tested with 8 processes on one PostgreSQL database (Railway replicas, pm2 cluster mode).

## What the official APIs allow

People often ask for things that WhatsApp, Telegram and SMS providers don't offer. Here is what is possible:

| Question                | WhatsApp (Cloud API)                                                                                                                          | Telegram (Bot API)                   | SMS                          | What MessageGate does                                                                                                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does the number exist?  | No check before sending. Error 131026 on the first send means WhatsApp could not deliver (not on WhatsApp, terms not accepted, or an old app) | Only for people who started your bot | Paid carrier lookups exist   | Free format check; optional Twilio line-type lookup (cached, budget-capped); learns "not reachable on WhatsApp" from the first send and tries again later                                                     |
| Is the person online?   | Not available                                                                                                                                 | Not available                        | Not available                | Shows the **last activity** instead: last reply, last delivery, last read                                                                                                                                     |
| Has the person read it? | Yes, a `read` status, unless the recipient turned read receipts off                                                                           | No read receipts for bots            | Delivery receipt only        | A timeline per message and a read rate per template; read rates are a lower bound                                                                                                                             |
| Can it receive RCS?     | –                                                                                                                                             | –                                    | Twilio has no RCS lookup API | Sends with RCS and falls back to SMS on error 63036, which can also mean the phone is off or offline, so RCS is tried again later. With Twilio's own SMS fallback on, Twilio checks RCS support when it sends |
| Is the number active?   | –                                                                                                                                             | –                                    | HLR lookups (paid)           | Optional seven.io HLR check, cached; can stop sends to unassigned numbers (`NUMBER_INACTIVE`)                                                                                                                 |

## Quick start

1. Install:

   ```bash
   npm install strapi-plugin-magic-messagegate
   ```

2. Configure the plugin in `config/plugins.js`:

   ```js
   module.exports = ({ env }) => ({
     'magic-messagegate': {
       enabled: true,
       config: {
         encryptionKey: env('MESSAGEGATE_ENCRYPTION_KEY'), // 16+ characters, never change it later
         publicUrl: env('PUBLIC_URL'), // https://cms.example.com, used for webhook URLs
       },
     },
   });
   ```

3. Build and start Strapi, then open **MessageGate** in the admin menu.
4. **Accounts → Connect a channel.** SMS or Telegram are the quickest for a first test; WhatsApp needs a Meta app (see below).
5. **Templates → Create template**, then send it from **Messages → Send message**, or from code:

   ```js
   await strapi
     .plugin('magic-messagegate')
     .service('messages')
     .send({
       to: '+4915123456789',
       template: 'order_shipped',
       language: 'de',
       variables: { first_name: 'Anna', order_id: 'A-10423' },
       idempotencyKey: 'order-shipped-A-10423',
     });
   ```

Requirements: Strapi `^5.38.0`, Node.js `^22.21.0 || >=24.9.0 <=26.x.x`, PostgreSQL, MySQL 8 or SQLite.

Without `encryptionKey`, MessageGate falls back to `MESSAGEGATE_ENCRYPTION_KEY`, then `APP_KEYS`, then `ADMIN_JWT_SECRET`. If the key changes later, stored secrets and phone numbers can no longer be read.

## Screenshots

![Message log with number, sent text, status and reply](https://schero94.github.io/Magic-MessageGate/img/messages.png)

_Who got which message, whether it arrived and whether they answered._

![Ready texts for a new template](https://schero94.github.io/Magic-MessageGate/img/template-starters.png)

_A new template starts from a ready text._

![Template editor with a live WhatsApp preview](https://schero94.github.io/Magic-MessageGate/img/template-editor.png)

_Template editor with a live WhatsApp preview._

![Inbox as a messenger: conversations on the left, a chat with a photo, replies and delivery ticks on the right](https://schero94.github.io/Magic-MessageGate/img/inbox-conversation.png)

_The inbox: all conversations, and the open one as a chat across WhatsApp, RCS, Telegram and SMS._

![Connect WhatsApp through Meta](https://schero94.github.io/Magic-MessageGate/img/connect-whatsapp.png)

_Connect WhatsApp through Meta, including the Business App QR path._

![Delivery, read and reply rates per channel and template](https://schero94.github.io/Magic-MessageGate/img/analytics.png)

_Delivery, read and reply rates per channel and template._

More screens (inbox, contacts, settings, RCS cards) are on the [docs site](https://schero94.github.io/Magic-MessageGate/#screens). Every screen in light, dark and phone width is in the [`pics/` folder on GitHub](https://github.com/Schero94/Magic-MessageGate/tree/main/pics).

## Connect your channels

### WhatsApp (Meta Cloud API)

What the account owner sets up once at Meta:

1. A **Meta business portfolio** and a **Meta app** with the WhatsApp product. **Business verification** raises your sending limits.
2. A **phone number**: a new number for the API, or your existing **WhatsApp Business App** number. Meta calls the second option _coexistence_: you keep using the app on your phone, and Strapi sends through the API.
3. A payment method in WhatsApp Manager. Meta charges per delivered template message, by category (marketing, utility, authentication). Since 2026-10-01 Meta also charges utility templates sent inside the 24-hour window, and service messages (free-text replies) beyond 1,000 per phone number and month; see [Meta's pricing page](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing).

Then, in **Accounts → Connect a channel → WhatsApp**, pick one of two ways:

- **Connect with Meta (Embedded Signup).** Opens Meta's own window (Embedded Signup v5; v2 and v3 ended on 2026-10-15). Choose a new number, or choose the WhatsApp Business App and scan the QR code with the app. MessageGate exchanges the code for a token on the server (Meta's code is valid for 5 minutes) and subscribes your app to the number. Server config:

  ```js
  config: {
    providers: {
      meta: {
        embeddedSignup: {
          appId: env('META_APP_ID'),
          configId: env('META_SIGNUP_CONFIG_ID'),
          appSecret: env('META_APP_SECRET'),
          verifyToken: env('META_WEBHOOK_VERIFY_TOKEN'), // 16-128 characters: A-Z a-z 0-9 _ -
        },
      },
    },
  },
  ```

  In the Meta app, set the webhook callback URL to `https://<your-cms>/api/magic-messagegate/webhooks/meta/app` with the same verify token, and subscribe to the `messages`, `message_template_status_update` and `user_preferences` fields.

  For WhatsApp Business App numbers (coexistence), Meta also asks for the fields `account_update`, `history`, `smb_app_state_sync` and `smb_message_echoes` ([onboarding Business App users](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users.md)). MessageGate answers them with 200 but does not import the synced history, contacts or echoes yet; messages the owner sends from the app do not appear in the inbox. A coexistence number sends at most 20 messages per second, so MessageGate sets the account's rate limit to 20 per second.

  Strapi's content security policy blocks Meta's script by default. Allow it in `config/middlewares.js`:

  ```js
  {
    name: 'strapi::security',
    config: {
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'script-src': ["'self'", 'https://connect.facebook.net'],
          'frame-src': ["'self'", 'https://www.facebook.com', 'https://web.facebook.com'],
        },
      },
    },
  },
  ```

  If the Meta window can't load, the wizard says so and offers the manual path.

- **Enter credentials manually.** Paste the access token, phone number ID, WhatsApp Business Account ID and app secret. MessageGate then shows the webhook URL and verify token to copy into the Meta app.

### Telegram

1. Open [@BotFather](https://t.me/BotFather), create a bot and copy its token.
2. Paste the token in **Accounts → Connect a channel → Telegram**. MessageGate registers the webhook with a secret token.
3. A bot can't message someone by phone number. People link their chat through a one-time link (`https://t.me/<your_bot>?start=…`, valid for 30 minutes) that you create in **Contacts** or from code with `service('telegram').createLink(contactId)`.

MessageGate paces Telegram like the [Bot FAQ](https://core.telegram.org/bots/faq) asks: at most one message per second to a chat and 30 per second per bot (set a different `perSecond` limit on the account if your bot has paid broadcasts). Messages over the limit wait a second; they do not count as a failed attempt.

### SMS (seven.io or Twilio)

- **seven.io**: API key, signing key for status reports, sender ID. The same account can run the paid HLR check.
- **Twilio**: account SID, auth token, and a sender number or messaging service. The same account can run the paid line-type lookup.

Copy the webhook URL shown for the account into the provider's status and inbound settings so delivery receipts and replies arrive.

- **seven.io**: **Test connection** registers the webhook for you through seven.io's [hooks API](https://docs.seven.io/en/rest-api/endpoints/webhooks): one hook each for `dlr` (status reports) and `sms_mo` (inbound SMS), request method **JSON**, pointing at the account's webhook URL. It needs a public https `server.url`. Existing hooks are read first, so testing again creates no duplicates, and hooks MessageGate did not create are never changed or deleted. The account card shows the result; **Remove webhook** deletes only the hooks MessageGate created (deleting the account does the same). seven.io signs webhooks with the account's signing key (Developer → API settings), so enter it in MessageGate as well. A hook added by hand must also use the request method JSON: seven.io's default sends form fields, which MessageGate ignores (the Strapi log then says so, and the account card warns about a non-JSON hook for its URL). SMS texts are cut at 1520 characters, seven.io's limit.
- **Twilio**: set the URL as the status callback and the incoming-message webhook of the number or Messaging Service. With Advanced Opt-Out, a `STOP` reply revokes consent even when the keyword is not in MessageGate's own list, and Twilio error 21610 (recipient unsubscribed) does the same. MessageGate answers inbound messages with an empty TwiML `<Response/>` (no automatic reply). Signatures are checked like Twilio's own validator (URL with and without the port, repeated form fields, `bodySHA256` for JSON bodies); if you sign webhooks with a shared key instead of the auth token, enter its ID and secret in the optional "Webhook signing key" fields (HMAC-SHA256 or SHA1, read from `X-Twilio-Webhooks-Signature-Settings`).

Webhook URLs and file links follow `api.rest.prefix` from `config/api` (default `/api`).

### RCS (Twilio)

1. Get an RCS sender approved in the Twilio Console and add it to a **Messaging Service**.
2. **Accounts → Connect a channel → RCS**: account SID, auth token and the Messaging Service SID. Leave "Let Twilio fall back to SMS" off, so MessageGate's chain decides (WhatsApp → RCS → SMS) and every step has its own timeline.
3. Set the account's webhook URL as the Messaging Service's status callback and incoming-message URL.
4. Grant `rcs` consent for contacts like for the other channels. Plain RCS text templates work at once; rich cards with a title, image and buttons need **Create on Twilio** in the template editor.

Twilio offers no "can this number receive RCS" check. MessageGate tries RCS and remembers error 63036 for 72 hours: Twilio uses it for a phone that is off or offline as well as for one without RCS, so it is often temporary. With "Let Twilio fall back to SMS" on, attachments must stay under 5 MB, the MMS limit.

## Sending messages

### From Strapi code

```js
const messages = strapi.plugin('magic-messagegate').service('messages');

// An order update: WhatsApp first, SMS if the number isn't on WhatsApp.
const { id, status, channel, duplicate } = await messages.send({
  to: '+4915123456789',
  template: 'order_shipped',
  language: 'de',
  variables: { first_name: 'Anna', order_id: 'A-10423' },
  idempotencyKey: 'order-shipped-A-10423',
});

// A login code: an AUTHENTICATION template with transactional: true
// needs no marketing consent, and it is dropped if it can't go out in time.
await messages.send({
  to: '+4915123456789',
  channel: 'sms',
  template: 'login_code',
  variables: { code: '482913' },
  transactional: true,
  notAfter: new Date(Date.now() + 10 * 60_000),
  idempotencyKey: `login-${sessionId}`,
});
// On WhatsApp, authentication templates use Meta's preset text: create them in
// WhatsApp Manager, run "Sync templates", and pass the code (at most 15
// characters) as variable `1`. MessageGate puts it into the body and the OTP button.

const detail = await messages.get(id); // status, timeline, sent text, replies
```

**Attachments.** Add `attachment: { fileId }` (media library) or `attachment: { url: 'https://…', mimeType: 'application/pdf' }`. JPEG, PNG, PDF and MP4 are allowed. WhatsApp, RCS and Telegram send the file; SMS gets a signed link valid for 72 hours (Settings → Inbox and files). A channel that can't carry the file (too large, wrong type) is skipped. Only a reference is stored, never the file.

**Dry run.** `messages.send(input, { dryRun: true })` returns the channel chain, which channels can be used and why not, the account and the rendered payload, without sending or charging anything. Handy in tests and before a campaign.

**Variables in WhatsApp buttons.** A URL button can end in one variable, for example `https://shop.example/track/{{order_id}}`. Pass only the suffix (`order_id: 'A-10423'`); WhatsApp appends it to the URL Meta approved, so a variable can never point the button at another site. Copy-code buttons take their value from `variables` too (at most 15 characters).

### Who got what, and who answered

```js
const messages = strapi.plugin('magic-messagegate').service('messages');

// Messages of one template that got an answer, newest first.
const { results } = await messages.list({ templateKey: 'appointment_reminder', replied: true }, { revealPhone: true });
// → [{ id, status, recipient: { phone }, account: { name, sender }, content: { text }, replies: { count, lastAt } }]

const { replies } = await messages.get(results[0].id, { revealPhone: true });
for (const reply of replies.items) {
  reply.contact.phone; // the number that answered
  reply.text; // what it said
  reply.replyMatch; // 'quoted' or 'recent'
}
```

Filters: `phone`, `contactId`, `replied`, `templateKey`, `status`, `channel`, `from`, `to`, `page`, `pageSize`. Without `revealPhone` numbers are masked.

**How a reply finds its message.** When the contact quotes a message or taps one of its buttons, the provider names it: `replyMatch: 'quoted'`. Most people just write back, and SMS has no quotes at all. Then the reply belongs to the last message sent to that number on that channel within 72 hours (Settings → Inbox and files): `replyMatch: 'recent'`. The admin marks these as "Matched by time". Before an irreversible step, such as a cancellation, check for `quoted` or a button payload.

**What is kept.** The sent text is stored encrypted and deleted with the message after the retention period (90 days). One-time codes are never kept: authentication templates, template keys such as `login_code`, and variables such as `code`, `otp` or `pin`. For any other text that must not be stored, send with `logText: false`; to store no texts at all, turn off **Settings → Data retention → Keep sent texts**.

### From another service (Content API)

Create a Strapi API token (Settings → API Tokens) with the MessageGate permissions, then:

```bash
curl -X POST https://cms.example.com/api/magic-messagegate/messages \
  -H "Authorization: Bearer $STRAPI_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"data":{"to":"+4915123456789","template":"order_shipped","language":"de","variables":{"first_name":"Anna","order_id":"A-10423"},"idempotencyKey":"order-shipped-A-10423"}}'
```

| Method | Path                                              | Purpose                                    |
| ------ | ------------------------------------------------- | ------------------------------------------ |
| POST   | `/api/magic-messagegate/messages`                 | send (202 new, 200 duplicate)              |
| GET    | `/api/magic-messagegate/messages/:id`             | status and timeline                        |
| GET    | `/api/magic-messagegate/messages`                 | the log (separate permission)              |
| GET    | `/api/magic-messagegate/messages/:id/replies`     | replies with number (separate permission)  |
| POST   | `/api/magic-messagegate/consent`                  | record or revoke consent                   |
| POST   | `/api/magic-messagegate/telegram-link`            | create a Telegram link for a phone number  |
| POST   | `/api/magic-messagegate/lookup`                   | check a number (`hlr: true` for HLR)       |
| POST   | `/api/magic-messagegate/capabilities`             | free summary: valid, active, WhatsApp, RCS |
| POST   | `/api/magic-messagegate/templates/render`         | render a template without sending          |
| GET    | `/api/magic-messagegate/inbound`                  | inbound messages (separate permission)     |
| GET    | `/api/magic-messagegate/inbound/:id/media`        | an inbound file (or `?as=base64`)          |
| POST   | `/api/magic-messagegate/inbound/:id/reply`        | answer on the same channel                 |
| GET    | `/api/magic-messagegate/conversations/:contactId` | inbound and outbound history               |

The Content API only accepts API tokens. Users-permissions logins are refused, because these routes act on any phone number. Set `contentApi.allowUsersPermissions: true` only if you add your own checks.

The full contract (every field, status, event and error code) is in [AGENTS.md](https://github.com/Schero94/Magic-MessageGate/blob/main/AGENTS.md).

### Events

React to deliveries without polling. Payloads carry no phone numbers and no message text:

```js
strapi.eventHub.on('messagegate.message.failed', ({ messageId, channel, code }) => {
  strapi.log.warn(`Message ${messageId} on ${channel} failed: ${code}`);
});
```

Events: `messagegate.message.queued`, `.held`, `.sent`, `.delivered`, `.read`, `.failed`, `.uncertain`, `.expired`, `.discarded`, `.fallback`, `.received`, plus `messagegate.media.ready`, `messagegate.media.failed`, `messagegate.contact.opted-out`, `messagegate.contact.unreachable` and `messagegate.template.status-changed`. Every event is emitted by exactly one process. The same events can go to your own https endpoint, signed with HMAC-SHA256 (Settings → Outgoing webhook; verification code in [AGENTS.md](https://github.com/Schero94/Magic-MessageGate/blob/main/AGENTS.md#outgoing-webhook)).

## Receiving messages

Every reply, button tap, photo, document, voice note or location arrives once as `messagegate.message.received`. Text, captions and files are stored encrypted or in your media library, never in the event.

### Access inbound messages and files from your code

```js
const mg = strapi.plugin('magic-messagegate');

mg.service('inbound').onReceived(async ({ inboundId, kind, buttonPayload }) => {
  const message = await mg.service('inbound').get(inboundId); // text, button, location, media status
  if (kind === 'media' && message.media.status === 'ready') {
    const file = await mg.service('inbound').getMedia(inboundId, { as: 'buffer' }); // or 'stream', 'base64'
    // or a signed URL for a service that fetches files: inbound.createMediaUrl(inboundId, { ttlSeconds: 300 })
  }
  const { items } = await mg.service('conversations').history({ inboundId }); // inbound and outbound, in order
  await mg.service('messages').reply(inboundId, { text: 'Thanks, we are on it.' });
  await mg.service('inbound').markProcessed(inboundId); // idempotent: alreadyProcessed on later calls
});
```

Files arrive a moment later than the message: wait for `messagegate.media.ready` (or check `media.status`). The data can be passed to any processing of your own. Do the work after the event, not inside it, and don't log message text.

### Recipes

**Appointment confirm or cancel with buttons.** Send a template with two quick-reply buttons (payloads `appt_yes`, `appt_cancel`; Telegram: inline buttons; RCS: suggested replies). Then:

```js
strapi.eventHub.on('messagegate.message.received', async ({ inboundId, buttonPayload, replyTo }) => {
  if (!buttonPayload?.startsWith('appt_')) return; // a tapped button always names its message
  const appointment = await findAppointmentByMessage(replyTo); // replyTo = the message with the buttons
  await (buttonPayload === 'appt_yes' ? confirm(appointment) : cancel(appointment));
  await strapi.plugin('magic-messagegate').service('inbound').markProcessed(inboundId);
});
```

**Support auto-reply and keyword routing.** Look at `message.text` (`inbound.get`), route keywords (`RECHNUNG`, `TERMIN`) to your own handlers and answer with `messages.reply(inboundId, { text })`. On WhatsApp, free text only works within 24 hours of the customer's last message; after that, `reply` fails with `WINDOW_CLOSED` and you send a template instead (`{ template, variables }`).

**Receipt photo → order.** On `messagegate.media.ready`, load the file with `inbound.getMedia(inboundId)` (or link the media library file by `fileId`) and attach it to the order the conversation belongs to (`history` or `replyTo`).

**Voice note → support.** `media.mime` is `audio/ogg` with `duration`; forward `inbound.createMediaUrl(inboundId)` (5 minutes) to your support tool instead of the file itself.

**Idempotent worker.** Process `GET /api/magic-messagegate/inbound?processed=false` in a loop and call `POST /inbound/:id/processed`; `alreadyProcessed: true` tells a second worker to skip.

**Virus scan.** Register a scanner in every process (for example in your app's `bootstrap`); files stay in quarantine, not stored, until it answers `clean`:

```js
strapi
  .plugin('magic-messagegate')
  .service('inbound')
  .onMediaScan(async ({ bytes, mime }) => {
    return (await myScanner.scan(bytes)) ? 'clean' : 'infected';
  });
```

**External consumer.** Turn on Settings → Outgoing webhook, copy the signing secret once and check `X-MessageGate-Signature` as shown in [AGENTS.md](https://github.com/Schero94/Magic-MessageGate/blob/main/AGENTS.md#outgoing-webhook). Deliveries carry ids and statuses only; fetch the text with the Content API.

**Login link through Magic Link.** Create the token with [Magic Link](https://github.com/Schero94/strapi-plugin-magic-link-v5) (`createToken`) and send its login URL by SMS or Telegram as a template variable. WhatsApp only allows login **codes** in `AUTHENTICATION` templates, not links, so send the code there (`transactional: true`).

### Inbound files: limits, storage and privacy

| Provider | Retrievable for                          | Size limit                                 | Notes                                                 |
| -------- | ---------------------------------------- | ------------------------------------------ | ----------------------------------------------------- |
| WhatsApp | 7 days                                   | 100 MB from customers (Meta), your `maxMb` | downloaded with the access token; URL valid 5 minutes |
| Telegram | 24 hours (MessageGate retries that long) | 20 MB (Bot API `getFile`), your `maxMb`    | photos, documents, voice notes, videos, stickers      |
| Twilio   | until deleted                            | your `maxMb`                               | basic auth; SMS (MMS) and RCS                         |
| seven.io | –                                        | –                                          | inbound SMS text only (no media documented)           |

Downloads stop at `inboundMedia.maxMb` (25 MB) while streaming, accept only allowed types, compare the first bytes with the type, remove EXIF location data from JPEG and PNG, and store the file in the media library folder **MessageGate inbound** (works with S3, Cloudinary and every other upload provider). Set **Inbound files → Do not store** to keep only metadata. Inbound messages and their files are deleted after 90 days (Settings → Inbox and files) and with a GDPR erasure; the GDPR export includes them.

## Configuration

`config/plugins.js` holds the infrastructure settings. Business settings are edited in **MessageGate → Settings** and stored in the database.

| Option                                    | Default                   | Description                                                           |
| ----------------------------------------- | ------------------------- | --------------------------------------------------------------------- |
| `encryptionKey`                           | env fallback (see above)  | Key for secrets and phone numbers at rest                             |
| `publicUrl`                               | `server.url`              | Public base URL used to build webhook URLs                            |
| `defaultCountry`                          | `DE`                      | Country for numbers written without `+`                               |
| `defaultNotAfterHours`                    | `24`                      | Deadline for messages without `notAfter`                              |
| `worker.enabled`                          | `true`                    | Set `false` on a process that should not send (for example web-only)  |
| `worker.intervalMs`                       | `5000`                    | How often each process looks for due messages                         |
| `worker.batchSize` / `worker.concurrency` | `10` / `2`                | Messages per claim / sent in parallel per process                     |
| `worker.leaseMs`                          | `120000`                  | How long a claimed message stays reserved                             |
| `retry.delaysMs`                          | `[60000, 300000, 900000]` | Waits before retries 1 to 3                                           |
| `retry.jitter`                            | `0.2`                     | Random spread of the waits (±20 %)                                    |
| `contentApi.allowUsersPermissions`        | `false`                   | Let users-permissions logins call the Content API                     |
| `rateLimits.sendPerMinute`                | `120`                     | Content API sends per API token, shared by all processes              |
| `rateLimits.lookupPerMinute`              | `30`                      | Content API lookups per caller                                        |
| `rateLimits.webhookPerMinute`             | `1200`                    | Webhook requests per account (signature-valid Meta POSTs not counted) |
| `rateLimits.adminWritePerMinute`          | `60`                      | Admin write actions per admin user                                    |
| `rateLimits.inboundPerMinute`             | `300`                     | Content API reads of inbound messages and files per token             |
| `rateLimits.downloadPerMinute`            | `60`                      | Signed file downloads per IP                                          |
| `providers.mode`                          | `live`                    | `sandbox`: in-process fake providers for tests (see below)            |
| `outgoingWebhooks.allowPrivateHosts`      | `false`                   | Development only: allow a local outgoing webhook receiver             |
| `providers.meta.graphVersion`             | `v26.0`                   | Pin a Graph API version, for example `v25.0`                          |
| `providers.meta.embeddedSignup`           | none                      | `appId`, `configId`, `appSecret`, `verifyToken` for Connect with Meta |
| `providers.<name>.timeoutMs`              | built in                  | Request timeout per provider (100 to 60000)                           |

**Settings page** (defaults in brackets): default country (DE), consent required (on), opt-out keywords, default channel chain (WhatsApp → RCS → SMS; installs from 1.0 keep their saved chain), up to 50 routing rules by template, tag or country, e-mail fallback through Magic Mail (off), paid lookups: Twilio line type and seven.io HLR (off, 30-day cache, 500 per month), stop sends to unassigned numbers (off), inbox retention (90 days), time to match replies without a quote (72 hours), inbound files (media library, 25 MB), SMS download links (72 hours), outgoing webhook (off), retention (messages 90 days, webhook receipts 7 days), keep sent texts (on).

### Sandbox for tests and CI

```js
// config/env/test/plugins.js
const { sandboxConfig } = require('strapi-plugin-magic-messagegate/testing');
module.exports = { 'magic-messagegate': { enabled: true, config: sandboxConfig() } };
```

In sandbox mode no message leaves the server. Test numbers decide the outcome: `+4915550000002` is read, `+4915550000003` is not on WhatsApp (falls back), `+4915550000004` can't receive RCS, `+4915550000005` stays undelivered, `+4915550000007` ends uncertain, `+4915550000008` is an unassigned number, `+4915550000009` is held by Meta (template pacing); every other number is delivered. `sandbox.simulateInbound({ to, text, buttonPayload, media: { mime, size } })` (or `POST /api/magic-messagegate/sandbox/inbound`) feeds replies and files into your automations, and `drain(strapi)` runs the workers right away. The full table is in [AGENTS.md](https://github.com/Schero94/Magic-MessageGate/blob/main/AGENTS.md#sandbox-tests-and-ci).

## Permissions

Settings → Administration Panel → Roles → Plugins → Magic MessageGate:

| Permission               | Allows                                                                   |
| ------------------------ | ------------------------------------------------------------------------ |
| Accounts: read / manage  | see accounts / connect, edit, test and delete them                       |
| Templates: read / manage | see and preview templates / create, edit and delete them                 |
| Templates: submit        | send WhatsApp templates to Meta for approval                             |
| Messages: read / send    | see messages, sent texts and timelines / send from the admin             |
| Messages: manage         | retry, discard, mark as sent                                             |
| Inbox: read              | see inbound messages, files and conversations                            |
| Inbox: manage            | mark conversations and messages as done                                  |
| Contacts: read           | see contacts and full phone numbers, run the free number check           |
| Contacts: manage         | change consent, link Telegram, erase, run paid lookups                   |
| Contacts: export         | GDPR export of a contact; with Messages: read, the CSV export of the log |
| Analytics: read          | see analytics                                                            |
| Settings: read / update  | see / change the settings                                                |

Phone numbers in messages and the inbox are masked for roles without **Contacts: read**, and reply texts need **Inbox: read**.

For the Content API, tick the MessageGate actions on the API token. The inbound routes (`inbound-api`) and the message log (`log-api`) are separate actions, so a token that only sends cannot read replies, numbers or texts.

## Consent and privacy

- Sending needs granted consent for the channel. The exception is an `AUTHENTICATION` template sent with `transactional: true` (login codes).
- An opt-out keyword in an incoming WhatsApp, SMS or Telegram message revokes consent for that channel right away, for every process.
- Phone numbers and Telegram chat IDs are stored encrypted and looked up by a keyed hash. Logs only show a short hash prefix, events show none.
- Inbound text, captions and locations are stored encrypted; inbound files go to the media library. Both are deleted after the inbox retention period.
- Messages, their sent texts and their events are deleted after the retention period. The send payload is removed as soon as a message is delivered; the text for the log is stored separately, encrypted, and can be switched off. One-time codes are never kept.
- The CSV export contains phone numbers and texts in plain form. Treat the file like any other customer list.
- **Contacts → Export** returns everything stored about one person, including inbound messages; **Erase** deletes it, including inbound files.
- `metadata` and `tags` are stored in plain text. Don't put personal data there.

## Security

- Every admin route needs an admin session and a MessageGate permission. The Content API needs an API token.
- Provider secrets are encrypted and never returned by the API; the admin only shows whether a secret is set.
- Webhooks use an unguessable URL per account plus the provider's signature: Meta `X-Hub-Signature-256`, the Telegram secret token, the seven.io signature with timestamp and nonce, the Twilio signature. Repeated deliveries are ignored. Failures answer `401` without detail.
- Template variables are plain text with length limits; control characters are removed and Telegram HTML is escaped.
- MessageGate never fetches a URL from user input. Attachment URLs must be public https URLs (no private, loopback or link-local hosts, no credentials) and are passed to the provider; SMS links to them are redirects. Inbound files are downloaded only from the provider's own hosts, with a size cap while streaming, a type allow-list and a check of the first bytes. The outgoing webhook URL is checked against the same rules before every delivery.
- Signed download links and media URLs carry an HMAC and an expiry; every invalid link gets the same `404`, and downloads are rate limited per IP. Files are served as downloads with `nosniff` and a sandboxing CSP.
- Request bodies, variables (50 per message), metadata keys (20), page sizes and search terms are bounded. Rate limits are counted in the database, so they hold across processes.
- Two runtime dependencies: `zod` and `libphonenumber-js`. 1.1 adds none.

Please report vulnerabilities privately through [GitHub security advisories](https://github.com/Schero94/Magic-MessageGate/security/advisories/new).

## Running several instances

MessageGate keeps its state in the database, so any number of Strapi processes can share it (Railway replicas, pm2 cluster mode, Kubernetes):

- The outbox claims messages with `FOR UPDATE SKIP LOCKED` on PostgreSQL and MySQL 8, and with a conditional update on SQLite, so each message is sent by exactly one process.
- Rate limits, the lookup budget and its cache, webhook de-duplication, inbound messages (unique per provider message id), media download jobs, outgoing webhook deliveries and maintenance jobs use shared database rows, so each event and each download happens once.
- Webhooks can reach any process. No sticky sessions are needed.

The test: 8 processes on one PostgreSQL database behind a round-robin balancer sent 500 messages with 0 duplicates. Status webhooks sent in random order to random processes all ended as `read`, and a STOP received by one process blocked the next send on another ([record](https://github.com/Schero94/Magic-MessageGate/blob/main/docs/acceptance/2026-11-11-cluster.md)).

Strapi creates and changes database tables at startup. For the first deploy, and for updates that change tables, start **one** replica first, then scale up.

## Costs

MessageGate is free (MIT). The providers charge you: Meta per delivered WhatsApp template message, and since 2026-10-01 also for utility templates inside the 24-hour window and for service messages beyond 1,000 per number and month ([pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)); MessageGate's cost estimate counts template categories only, Twilio per RCS message, seven.io or Twilio per SMS, Twilio per line-type lookup ([Lookup pricing](https://www.twilio.com/en-us/user-authentication-identity/pricing/lookup)) and seven.io per HLR check (0.01 EUR on the [seven.io price list](https://www.seven.io/en/prices/)). Lookups are cached for 30 days, and the monthly budget stops them when it is used up. Telegram is free. The sandbox costs nothing.

## FAQ

**Can MessageGate check whether a number has WhatsApp or RCS before sending?**
No. Neither Meta's Cloud API nor Twilio offers a lookup for it. MessageGate learns it from the first send and falls back to the next channel. For RCS, Twilio checks the device itself when it sends, but only with its own SMS fallback on (MessageGate's "Let Twilio fall back to SMS"); MessageGate sends `rcs:` numbers, which turns that fallback off, so its own chain decides. Error 63036 can be temporary (phone off or offline), so a learned "not RCS capable" expires. Unofficial WhatsApp checks are not used.

**Does MessageGate send e-mail?**
No. E-mail is an opt-in last step of the chain that hands the message to Magic Mail; it is off by default.

**Why is a message "uncertain"?**
The request reached the provider, but no clear answer came back in time. The provider may or may not have the message, so sending again could deliver it twice. An admin can retry it (after confirming the risk) or mark it as sent.

**Why is a WhatsApp message "held by Meta"?**
Meta paces new or low-rated marketing and utility templates: it accepts the message but holds it until it has feedback on the template ([template pacing](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-pacing)). The message is neither sent nor failed yet, so MessageGate shows it as _held_ and waits for Meta's status webhook: usually within an hour Meta either sends it (it becomes sent, then delivered) or drops it with error 132015 because the template was paused (it becomes failed, and the fallback chain runs). Don't send it again while it is held.

**Can I send free text on WhatsApp?**
Only within 24 hours after the contact last wrote to you. Outside that window, Meta requires an approved template.

**Do I need Magic Mail?**
No. It is only used for the optional, off-by-default e-mail step of the fallback chain.

**Can I connect my personal WhatsApp number?**
No. Only a WhatsApp Business App number (coexistence) or a new number can be connected through the official API.

**What do I need to subscribe to for Embedded Signup and coexistence?**
On the Meta app's webhook: `messages`, `message_template_status_update` and `user_preferences`. For WhatsApp Business App numbers (coexistence) Meta also asks for `account_update`, `history`, `smb_app_state_sync` and `smb_message_echoes` ([guide](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users.md)). MessageGate accepts these webhooks but does not import synced history, contacts or messages sent from the app.

**Why does a WhatsApp contact have no phone number?**
WhatsApp users can choose a username. Since April 2026 Meta then leaves out the phone number (`from`) unless you exchanged messages with that number in the last 30 days or have it in your contact book, and sends a business-scoped user ID (BSUID, like `DE.1234…`) instead ([Meta's guide](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids)). MessageGate (from 1.4) stores such a contact by that ID and shows `@username`; replies work, but SMS, RCS and WhatsApp authentication templates need the phone number.

**What does error 131026 mean?**
WhatsApp could not deliver the message. Meta lists several causes: the number is not on WhatsApp, the user has not accepted the current terms, or the app is too old ([error codes](https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes)). Several of these pass, so MessageGate (from 1.4) skips WhatsApp for that contact for 30 days, or until the contact writes or a message is delivered, and uses the next channel meanwhile.

**Do I need to register US numbers for SMS?**
For US recipients, yes, with Twilio. Messages from a US 10-digit long code (10DLC) number that is not linked to an approved A2P 10DLC campaign are blocked (Twilio error 30034; [A2P 10DLC](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc)), and US or Canadian toll-free numbers cannot send SMS until their toll-free verification is approved ([toll-free verification](https://www.twilio.com/docs/messaging/compliance/toll-free/console-onboarding)). Register in the Twilio Console before you send; MessageGate shows the Twilio error code when a message is refused.

## Migrating from Magic WhatsApp

`strapi-plugin-magic-whatsapp` drove WhatsApp Web through the unofficial `baileys` library and a QR session. That breaks WhatsApp's terms and puts numbers at risk of a ban, so it is gone. MessageGate is a new plugin (`magic-messagegate`) with new routes, permissions and tables; the old package was never published to npm. To move over:

1. Remove the old plugin from `package.json` and `config/plugins.js`, and delete its `.whatsapp-auth` folder.
2. Install MessageGate and connect your number through Meta (the Business App number works through coexistence).
3. Recreate your templates and submit the WhatsApp ones to Meta.

Details are in the [changelog](https://github.com/Schero94/Magic-MessageGate/blob/main/CHANGELOG.md).

## For AI agents

[AGENTS.md](https://github.com/Schero94/Magic-MessageGate/blob/main/AGENTS.md) is the exact API contract for coding agents. The docs site also serves [`llms.txt`](https://schero94.github.io/Magic-MessageGate/llms.txt) and [`llms-full.txt`](https://schero94.github.io/Magic-MessageGate/llms-full.txt).

## Contributing

```bash
npm ci
npm run lint && npm run format:check
npm test          # unit tests, contract tests against the providers' official specs, 8 processes on SQLite
npm run test:pg   # 8 processes on PostgreSQL (set MG_TEST_PG_URL)
npm run test:admin # admin entry points in React StrictMode
npm run test:live # opt-in: real Meta, Twilio, seven.io and Telegram APIs (your own credentials)
npm run build && npm run verify
```

**Provider contracts.** Every adapter request is checked offline against the provider's own pinned specification: Meta's official WhatsApp OpenAPI, Twilio's `twilio-oai`, seven.io's `api-schemes`, and the Telegram Bot API tables (Telegram publishes no OpenAPI). The specs' examples are fed back through the adapters and webhook handlers. Sources, pins and the defects found in the official specs: [docs/contract-tests.md](https://github.com/Schero94/Magic-MessageGate/blob/main/docs/contract-tests.md). The provider audit behind them: [docs/audits/2026-11-20-provider-apis.md](https://github.com/Schero94/Magic-MessageGate/blob/main/docs/audits/2026-11-20-provider-apis.md).

**Live tests.** `npm run test:live` uses safe modes where providers offer them (Twilio test credentials and magic numbers, the Meta test number, your own Telegram chat) and only spends money or changes webhooks with explicit switches. Keys, switches and the webhook end-to-end runs through a cloudflared tunnel: [docs/live-tests.md](https://github.com/Schero94/Magic-MessageGate/blob/main/docs/live-tests.md).

`npm run test:admin` renders every admin entry point (the seven sections of the plugin page, the template editor, the homepage widget, and the message, send, contact, number check and account dialogs) inside `React.StrictMode` with the providers of the Strapi admin, in jsdom with a fake network. It fails on a mutation sent twice, a read repeated without aborting the first one, an interval, listener, connection or observer left after unmount, and any console error or warning. A separate CI job runs the same tests against React 19 for information only: the plugin's peer range is React 18, like the Strapi 5 admin.

Issues and pull requests are welcome at [github.com/Schero94/Magic-MessageGate](https://github.com/Schero94/Magic-MessageGate/issues). See [CONTRIBUTING.md](https://github.com/Schero94/Magic-MessageGate/blob/main/CONTRIBUTING.md) for the checks, the 8-process acceptance run and releases; the design decisions are in [CONCEPT.md](https://github.com/Schero94/Magic-MessageGate/blob/main/CONCEPT.md).

### Compatibility canary

A scheduled workflow, `.github/workflows/canary.yml`, runs every Monday at 04:17 UTC and on demand (Actions → Compatibility canary → Run workflow). It installs the newest Strapi 5.x release over the lockfile and tests the plugin on the newest Node.js release, the newest LTS and every LTS line inside `engines.node`: the build, the tests, the admin tests and both verify scripts, as the `verify` job of `ci.yml` runs them. There is no separate Strapi boot test in this repository; the workbench fleet canary boots the plugin with the other plugins.

A failure opens or updates one issue labelled `compat` ("Compatibility: Strapi X.Y.Z / Node A.B.C") with the failing jobs, the failing step and a log excerpt; the next green run closes it. The last passing and the last run are recorded in the closed issue "Compatibility canary state". A manual run can force a Strapi version (`strapi`) or Node.js versions (`node`), and `dry-run` prints the plan instead of writing issues. Pull requests that change the canary run it as a dry run. The logic lives in `.github/scripts/compat-canary.mjs` (byte-identical in every plugin of the workbench, unit-tested in `compat-canary.test.mjs`).

## Showcase your company

Using Magic MessageGate in production? [Add your company](https://github.com/Schero94/Magic-MessageGate/issues/new?template=showcase.yml) to the "Used by" section of the [documentation site](https://schero94.github.io/Magic-MessageGate/#used-by). The form asks for the company name, the website, a logo (PNG, JPEG or WebP, uploaded to the issue) and an optional one-line description.

A maintainer reviews every request and approves it with the `showcase-approved` label. `.github/workflows/showcase.yml` then validates the issue with `.github/scripts/showcase.mjs`, converts the logo to a WebP of at most 320 x 160 pixels and opens a `docs:` pull request that changes `docs/site/showcase.json`. The logo appears on the site after that pull request is merged. Website links carry `rel="ugc noopener"`. To remove an entry, open an issue that names the company; a maintainer then applies the `showcase-remove` label.

## License

[MIT](https://github.com/Schero94/Magic-MessageGate/blob/main/LICENSE)
