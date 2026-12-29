<p align="center"><img src="https://schero94.github.io/Magic-MessageGate/img/icon-128.png" width="96" height="96" alt="Magic MessageGate icon" /></p>

# Magic MessageGate

**WhatsApp, RCS, Telegram and SMS for Strapi 5: send templates and files, receive replies, buttons and photos, track delivery, fall back automatically.**

[![npm version](https://img.shields.io/npm/v/strapi-plugin-magic-messagegate.svg)](https://www.npmjs.com/package/strapi-plugin-magic-messagegate)
[![npm downloads](https://img.shields.io/npm/dm/strapi-plugin-magic-messagegate.svg)](https://www.npmjs.com/package/strapi-plugin-magic-messagegate)
[![CI build status](https://img.shields.io/github/actions/workflow/status/Schero94/Magic-MessageGate/release.yml?branch=main&label=CI&logo=github)](https://github.com/Schero94/Magic-MessageGate/actions/workflows/release.yml?query=branch%3Amain)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/Schero94/Magic-MessageGate/blob/main/LICENSE)
[![Strapi 5.38+](https://img.shields.io/badge/Strapi-5.38%2B-4945FF.svg)](https://github.com/Schero94/Magic-MessageGate#quick-start)
[![Documentation site](https://img.shields.io/badge/docs-project%20site-6d4aff.svg)](https://schero94.github.io/Magic-MessageGate/)

Send a template from your Strapi code, or from any other service, with one call. MessageGate picks the channel, fills in the variables, sends the message exactly once, follows it from _sent_ to _delivered_ to _read_, and moves on to the next channel when one can't reach the number: RCS, then WhatsApp, then Telegram, and SMS last. Replies come back as events with their text, button and files, so your code can answer them. It only uses the official provider APIs, so there is no WhatsApp Web session that can get your number banned.

**send → receive → process → automate**: `messages.send` → `messagegate.message.received` → `inbound.get` / `inbound.getMedia` / `conversations.history` → `messages.reply` → `inbound.markProcessed`.

![Message details with the sent text, its delivery status and the replies with their number](https://schero94.github.io/Magic-MessageGate/img/message-replies.png)

## Features

- **Four channels, one API.** WhatsApp through Meta's Cloud API or through Twilio, RCS through Twilio, Telegram through the Bot API, SMS through seven.io or Twilio. With two accounts on a channel, the second one takes over when the first can't send. No vendor SDKs; each provider is a small HTTPS client.
- **One message for all channels.** Write it once, with answer buttons, a list, a question, links, a call button or a code to copy. Every channel gets its own form: a rich card on RCS, a template with buttons on WhatsApp, buttons or a real poll on Telegram, numbered answers by SMS. The preview shows all four. A tap, a vote and an SMS with "2" arrive as the same kind of answer. [How it works](#one-message-for-all-channels).
- **Templates with variables and buttons.** Start from a ready text (order shipped, appointment, payment, pickup, feedback) in five languages or from an empty one, insert variables from a menu, add languages and channels under one key, send a test and copy the code. The editor has a live preview for WhatsApp, RCS rich cards, Telegram and SMS (including the SMS part count). WhatsApp templates (also with image, video or PDF headers) are submitted to Meta from Strapi, directly or through Twilio; RCS cards become Twilio Content templates.
- **Attachments.** Send a PDF, image or video from the media library or a public https URL. WhatsApp, RCS and Telegram carry the file; SMS gets a short signed download link that expires.
- **A log of who got what.** The message list shows the number, the sent text, the status and whether the contact answered. Open a message to read the replies, each with the number it came from. Filter by number, reply, template, status, channel or date, export the result as CSV, or read the same log through the API.
- **Inbox.** Replies, button taps, photos, documents, voice notes and locations arrive as an exactly-once event. Files are downloaded, checked (size, type, content) and stored in the media library. Answer from code, or in the admin inbox, which works like a messenger: conversations on the left, the chat with delivery ticks on the right.
- **Testable.** A dry run shows the route and the rendered message without sending; a sandbox mode with magic test numbers runs your app tests without network or cost.
- **Exactly once.** A durable outbox in your database. Each message is sent once, also with several Strapi processes, and the same `idempotencyKey` never sends twice.
- **Delivery and read tracking.** Every message has a timeline: queued → sent → delivered → read, or failed with a reason in plain language.
- **Automatic channel choice.** RCS → WhatsApp → Telegram → SMS, in the order you set, with SMS always last. A channel that isn't set up or can't reach the contact is skipped, and a failed message goes to the next one. A number that isn't on WhatsApp or can't receive RCS is remembered. E-mail through [Magic Mail](https://github.com/Schero94/Magic-Mail) is an opt-in last step and off by default; MessageGate never sends e-mail itself.
- **Routing rules.** Choose the channel order per template, tag or country.
- **Consent built in.** Consent per channel, STOP keywords (`STOP`, `STOPP`, `ABMELDEN`, `UNSUBSCRIBE`, editable), GDPR export and erasure per contact.
- **Number checks.** A free format check (valid, mobile or landline), plus optional paid checks with a shared cache and monthly budget: Twilio line type and seven.io HLR (is the number assigned?). Sends to unassigned numbers can stop before they cost anything.
- **Safe retries.** Retries after about 1, 5 and 15 minutes, only when the provider provably did not take the message. When the outcome is unknown, the message becomes _uncertain_ and an admin decides, instead of risking a duplicate.
- **An admin that looks like Strapi.** Built only from the Strapi Design System, in English, German, French, Spanish and Portuguese, light and dark, down to phone width.
- **Ready for several instances.** Tested with 8 processes on one PostgreSQL database (Railway replicas, pm2 cluster mode), and with 200 contacts who get a message and answer it at the same time ([numbers](#running-several-instances)).

## What the official APIs allow

People often ask for things that WhatsApp, Telegram and SMS providers don't offer. Here is what is possible:

| Question                | WhatsApp (Cloud API)                                                                                                                          | Telegram (Bot API)                   | SMS                          | What MessageGate does                                                                                                                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Does the number exist?  | No check before sending. Error 131026 on the first send means WhatsApp could not deliver (not on WhatsApp, terms not accepted, or an old app) | Only for people who started your bot | Paid carrier lookups exist   | Free format check; optional Twilio line-type lookup (cached, budget-capped); learns "not reachable on WhatsApp" from the first send and tries again later                                                                |
| Is the person online?   | Not available                                                                                                                                 | Not available                        | Not available                | Shows the **last activity** instead: last reply, last delivery, last read                                                                                                                                                |
| Has the person read it? | Yes, a `read` status, unless the recipient turned read receipts off                                                                           | No read receipts for bots            | Delivery receipt only        | A timeline per message and a read rate per template; read rates are a lower bound                                                                                                                                        |
| Can it receive RCS?     | –                                                                                                                                             | –                                    | Twilio has no RCS lookup API | Sends with RCS and moves on to the next channel on error 63036, which can also mean the phone is off or offline, so RCS is tried again later. With Twilio's own SMS fallback on, Twilio checks RCS support when it sends |
| Is the number active?   | –                                                                                                                                             | –                                    | HLR lookups (paid)           | Optional seven.io HLR check, cached; can stop sends to unassigned numbers (`NUMBER_INACTIVE`)                                                                                                                            |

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
4. **Accounts → Connect a channel.** SMS or Telegram are the quickest for a first test; WhatsApp needs a Meta app or a WhatsApp number at Twilio (see below).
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

![Template for all channels: the message with its answers on the left, the preview per channel on the right](https://schero94.github.io/Magic-MessageGate/img/template-editor.png)

_One message for all channels, with a preview of each._

![Inbox as a messenger: conversations on the left, a chat with a photo, replies and delivery ticks on the right](https://schero94.github.io/Magic-MessageGate/img/inbox-conversation.png)

_The inbox: all conversations, and the open one as a chat across WhatsApp, RCS, Telegram and SMS._

![Choosing a channel to connect: WhatsApp with Meta or Twilio, RCS, Telegram and SMS](https://schero94.github.io/Magic-MessageGate/img/connect-channel.png)

_Connect a channel. WhatsApp works through Meta or Twilio._

![Delivery, read and reply rates per channel and template](https://schero94.github.io/Magic-MessageGate/img/analytics.png)

_Delivery, read and reply rates per channel and template._

More screens (inbox, contacts, settings, RCS cards) are on the [docs site](https://schero94.github.io/Magic-MessageGate/#screens). Every screen in light, dark and phone width is in the [`pics/` folder on GitHub](https://github.com/Schero94/Magic-MessageGate/tree/main/pics).

## Connect your channels

### WhatsApp

There are two ways, and your code is the same for both:

|                      | Meta's Cloud API                                                          | Twilio                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| What you need        | a Meta app and a phone number                                             | a Twilio account with a WhatsApp number, no Meta app                                                                                |
| Who bills you        | Meta                                                                      | Twilio: Meta's price plus a fee of its own per message, sent or received ([pricing](https://www.twilio.com/en-us/whatsapp/pricing)) |
| A good choice when   | WhatsApp is your main channel, or you want to keep using the Business App | SMS or RCS already run through Twilio, or you want one provider and one invoice for all three                                       |
| Text inside 24 hours | up to 4,096 characters                                                    | up to 1,600 characters                                                                                                              |
| Files                | images 5 MB, videos 16 MB, PDFs 100 MB                                    | up to 16 MB; no text next to a PDF or video; the name of a PDF comes from its web address                                           |

You can also connect both, for example as a backup. A WhatsApp number belongs to one provider at a time, so this takes two numbers. Meta reviews the templates in both cases, but each provider keeps its own copy: submit a template once for each, and the editor shows both states. The default account sends; when it can't, for example because its token has expired or its copy isn't approved, the other one takes over. Replies always leave through the number the contact wrote to.

#### WhatsApp through Meta (Cloud API)

What the account owner sets up once at Meta:

1. A **Meta business portfolio** and a **Meta app** with the WhatsApp product. **Business verification** raises your sending limits.
2. A **phone number**: a new number for the API, or your existing **WhatsApp Business App** number. Meta calls the second option _coexistence_: you keep using the app on your phone, and Strapi sends through the API.
3. A payment method in WhatsApp Manager. Meta charges per delivered template message, by category (marketing, utility, authentication). Since 2026-10-01 Meta also charges utility templates sent inside the 24-hour window, and service messages (free-text replies) beyond 1,000 per phone number and month; see [Meta's pricing page](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing).

Then, in **Accounts → Connect a channel → WhatsApp with Meta**, pick one of two ways:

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

#### WhatsApp through Twilio

1. Register your number in the Twilio Console under **Messaging → Senders → WhatsApp senders** ([guide](https://www.twilio.com/docs/whatsapp/self-sign-up)). To try it first, use the [Twilio sandbox](https://www.twilio.com/docs/whatsapp/sandbox) with the number `+14155238886`; it only reaches phones that joined it within the last three days.
2. **Accounts → Connect a channel → WhatsApp with Twilio**. If Twilio is already connected for SMS or RCS, MessageGate takes over that login and only needs the number. A Messaging Service works instead of a number, as long as it has only one WhatsApp sender.
3. MessageGate tests the connection and enters its webhook URL at Twilio, so that replies arrive. An address that is already set there is never replaced. For a Messaging Service or the sandbox, enter the URL once in the Twilio Console; the account card says where.
4. Open a template and choose **Submit to Meta** with the Twilio account. Twilio does not report the decision on its own, so MessageGate asks for it every few minutes. Templates for one-time codes are created in the Twilio Console and imported with **Sync templates**.

Connect every WhatsApp number that points to MessageGate. Messages to a number that isn't connected are ignored, with a warning in the log.

Buttons, lists and links inside the 24-hour window work as with Meta. Twilio needs a stored form for them, so MessageGate creates one per kind of message (named `mg_window_…` in the Twilio Console). It contains no message text and is used again.

### Telegram

1. Open [@BotFather](https://t.me/BotFather), create a bot and copy its token.
2. Paste the token in **Accounts → Connect a channel → Telegram**. MessageGate registers the webhook with a secret token.
3. A bot can't message someone by phone number. People link their chat through a one-time link (`https://t.me/<your_bot>?start=…`, valid for 30 minutes) that you create in **Contacts** or from code with `service('telegram').createLink(contactId)`.

MessageGate paces Telegram like the [Bot FAQ](https://core.telegram.org/bots/faq) asks: at most one message per second to a chat and 30 per second per bot (set a different `perSecond` limit on the account if your bot has paid broadcasts). Messages over the limit wait a second; they do not count as a failed attempt.

Telegram messages can carry buttons with answers, links and codes to copy, a photo or a PDF, and [polls](https://core.telegram.org/bots/api#sendpoll) whose votes are assigned to the contact. A bot connected before version 1.7 needs **Test connection** once before Telegram reports votes; until then a question goes out with buttons.

### SMS (seven.io or Twilio)

- **seven.io**: API key, signing key for status reports, sender ID. The same account can run the paid HLR check.
- **Twilio**: account SID, auth token, and a sender number or messaging service. The same account can run the paid line-type lookup.

Copy the webhook URL shown for the account into the provider's status and inbound settings so delivery receipts and replies arrive.

- **seven.io**: **Test connection** registers the webhook for you through seven.io's [hooks API](https://docs.seven.io/en/rest-api/endpoints/webhooks): one hook each for `dlr` (status reports) and `sms_mo` (inbound SMS), request method **JSON**, pointing at the account's webhook URL. It needs a public https `server.url`. Existing hooks are read first, so testing again creates no duplicates, and hooks MessageGate did not create are never changed or deleted. The account card shows the result; **Remove webhook** deletes only the hooks MessageGate created (deleting the account does the same). seven.io signs webhooks with the account's signing key (Developer → API settings), so enter it in MessageGate as well. A hook added by hand must also use the request method JSON: seven.io's default sends form fields, which MessageGate ignores (the Strapi log then says so, and the account card warns about a non-JSON hook for its URL). SMS texts are cut at 1520 characters, seven.io's limit.
- **Twilio**: set the URL as the status callback and the incoming-message webhook of the number or Messaging Service. With Advanced Opt-Out, a `STOP` reply revokes consent even when the keyword is not in MessageGate's own list, and Twilio error 21610 (recipient unsubscribed) does the same. MessageGate answers inbound messages with an empty TwiML `<Response/>` (no automatic reply). Signatures are checked like Twilio's own validator (URL with and without the port, repeated form fields, `bodySHA256` for JSON bodies); if you sign webhooks with a shared key instead of the auth token, enter its ID and secret in the optional "Webhook signing key" fields (HMAC-SHA256 or SHA1, read from `X-Twilio-Webhooks-Signature-Settings`).

Webhook URLs and file links follow `api.rest.prefix` from `config/api` (default `/api`).

### RCS (Twilio)

1. Get an RCS sender approved in the Twilio Console and add it to a **Messaging Service**.
2. **Accounts → Connect a channel → RCS**: account SID, auth token and the Messaging Service SID. Leave "Let Twilio fall back to SMS" off, so MessageGate's chain decides (RCS → WhatsApp → Telegram → SMS) and every step has its own timeline.
3. Set the account's webhook URL as the Messaging Service's status callback and incoming-message URL.
4. Grant `rcs` consent for contacts like for the other channels. Plain RCS text templates work at once; rich cards with a title, image and buttons need **Create on Twilio** in the template editor.

Twilio offers no "can this number receive RCS" check. MessageGate tries RCS and remembers error 63036 for 72 hours: Twilio uses it for a phone that is off or offline as well as for one without RCS, so it is often temporary. With "Let Twilio fall back to SMS" on, attachments must stay under 5 MB, the MMS limit.

## Sending messages

### From Strapi code

```js
const messages = strapi.plugin('magic-messagegate').service('messages');

// An order update: the first channel that reaches the contact, SMS last.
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

**Attachments.** Add `attachment: { fileId }` (media library) or `attachment: { url: 'https://…', mimeType: 'application/pdf' }`. JPEG, PNG, PDF and MP4 are allowed. WhatsApp, RCS and Telegram send the file; SMS gets a signed link valid for 72 hours (Settings → Inbox and files). A channel that can't carry the file (too large, wrong type) is skipped. The text is optional. WhatsApp through Twilio can't show text next to a PDF or a video, so MessageGate uses the next channel or refuses the message; send the file and the text one after the other. Only a reference is stored, never the file.

**Dry run.** `messages.send(input, { dryRun: true })` returns the channel chain, which channels can be used and why not, the account and the rendered payload, without sending or charging anything. Handy in tests and before a campaign.

**Variables in WhatsApp buttons.** A URL button can end in one variable, for example `https://shop.example/track/{{order_id}}`. Pass only the suffix (`order_id: 'A-10423'`); WhatsApp appends it to the URL Meta approved, so a variable can never point the button at another site. Copy-code buttons take their value from `variables` too (at most 15 characters).

### One message for all channels

**Templates → Create template** starts with a template for all channels. Write the text once and add what the message needs:

| Part                         | RCS (Twilio)          | WhatsApp                                                 | Telegram                 | SMS                        |
| ---------------------------- | --------------------- | -------------------------------------------------------- | ------------------------ | -------------------------- |
| Answers as buttons           | buttons               | buttons, above three behind "See all options"            | buttons                  | numbered: "1 Yes"          |
| List to choose from          | buttons               | a list within 24 hours of a message, otherwise buttons   | buttons                  | numbered                   |
| Question (one or more votes) | buttons, one tap each | buttons, one tap each                                    | a poll, votes per person | numbered, also "1 3"       |
| Link                         | button                | button (up to 2)                                         | button                   | written in the text        |
| Phone number                 | button                | button (1)                                               | written in the text      | written in the text        |
| Code to copy                 | written in the text   | button (1, up to 15 characters, WhatsApp sets the label) | button                   | written in the text        |
| Image, PDF, video            | on the card           | in the header                                            | photo, file or link      | a signed link that expires |
| **Bold**, _italic_           | plain text            | as written                                               | as written               | plain text                 |

The preview shows each channel and says where it differs. Under the hood, saving creates one normal template per channel with the same key, so approval, versions, sending, log and analytics work as before. WhatsApp templates still need Meta's approval and RCS cards **Create on Twilio**; a channel that isn't ready is skipped when you send. You can write a shorter text for a single channel, and existing templates can be extended with **Use on all channels**.

```js
const messages = strapi.plugin('magic-messagegate').service('messages');

await messages.send({
  to: '+4915123456789',
  template: 'appointment_reminder', // channel: 'auto' is the default
  variables: { first_name: 'Anna', time: '14:30' },
  metadata: { appointmentId: 'A-10423' }, // your own reference; stays with the message on every channel
  idempotencyKey: 'reminder-A-10423',
});

strapi.eventHub.on('messagegate.message.received', async ({ buttonPayload, replyTo }) => {
  if (!buttonPayload || !replyTo) return;
  const { metadata } = await messages.get(replyTo);
  // buttonPayload: 'yes', whether it was a tap on RCS, WhatsApp or Telegram, a vote, or an SMS with "1".
  // A question with several answers arrives as 'mon,wed'.
});
```

**Which channel is used.** MessageGate goes through RCS, WhatsApp, Telegram and SMS (change the order in **Settings**; SMS stays last). A channel is skipped right away when it has no account, no consent, no finished template or, on Telegram, no linked chat. For RCS and WhatsApp there is no official check in advance, so the first attempt is the check: when it fails, the next channel takes over, and the number is remembered. **Messages** shows for every message which channels were skipped and why.

**When a message is accepted but not delivered,** for example because the phone is off, MessageGate waits by default. With **Settings → Next channel without a delivery report after** (or `fallbackAfterMinutes`), the next channel follows after that time. RCS and WhatsApp may still deliver the first message later: Meta keeps trying for up to 30 days. The contact can then get it twice, and an SMS costs extra. That is why it is off by default. It never applies to Telegram, which sends no delivery reports, nor to a message whose status is _uncertain_.

**Answers by SMS** need an SMS sender that can receive: a phone number, not a name. The number or the exact wording of an answer counts as the answer to the newest question sent to this contact within 72 hours. Everything else stays a normal text, and STOP always opts out.

### Set everything up from code

Accounts, settings and templates can live in your repository instead of the admin. Describe them in `bootstrap`; at every start MessageGate creates what is missing, changes what differs and leaves the rest alone. This also works when several instances start at once.

```js
// src/index.js
module.exports = {
  async bootstrap({ strapi }) {
    const mg = strapi.plugin('magic-messagegate');

    if (process.env.TELEGRAM_BOT_TOKEN) {
      await mg.service('accounts').define({
        channel: 'telegram',
        provider: 'telegram',
        name: 'Shop bot',
        config: { botToken: process.env.TELEGRAM_BOT_TOKEN },
      });
    }

    await mg.service('templates').define({
      key: 'appointment_reminder',
      language: 'en',
      name: 'Appointment reminder',
      channels: ['rcs', 'whatsapp', 'telegram', 'sms'],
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
      submit: true, // hand it in at Meta and Twilio when they don't have it yet
    });
  },
};
```

New and changed accounts are tested right away, which also registers their webhook. What your code names wins over changes in the admin; with `overwrite: false`, a template is only created once and then belongs to the admins. More services change, submit and sync templates, manage accounts and contacts, and read the analytics. All fields and methods are in [AGENTS.md](https://github.com/Schero94/Magic-MessageGate/blob/main/AGENTS.md#set-up-from-code).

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

**How a reply finds its message.** When the contact quotes a message or taps one of its buttons, the provider names it: `replyMatch: 'quoted'`. Most people just write back, and SMS has no quotes at all. Then the reply belongs to the last message sent to that number on that channel within 72 hours (Settings → Inbox and files): `replyMatch: 'recent'`. The admin marks these as "Matched by time". Before an irreversible step, such as a cancellation, check for `quoted`. A tap on WhatsApp or Telegram and a vote always are, a tap on RCS is when Twilio names the message. An answer typed by SMS is `recent`: it belongs to the newest question.

**What is kept.** The sent text is stored encrypted and deleted with the message after the retention period (90 days). One-time codes are never kept: authentication templates, template keys such as `login_code`, and variables such as `code`, `otp` or `pin`. For any other text that must not be stored, send with `logText: false`; to store no texts at all, turn off **Settings → Data retention → Keep sent texts**.

### From another service (Content API)

Create a Strapi API token (Settings → API Tokens) with the MessageGate permissions, then:

```bash
curl -X POST https://cms.example.com/api/magic-messagegate/messages \
  -H "Authorization: Bearer $STRAPI_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"data":{"to":"+4915123456789","template":"order_shipped","language":"de","variables":{"first_name":"Anna","order_id":"A-10423"},"idempotencyKey":"order-shipped-A-10423"}}'
```

| Method | Path                                              | Purpose                                                            |
| ------ | ------------------------------------------------- | ------------------------------------------------------------------ |
| POST   | `/api/magic-messagegate/messages`                 | send (202 new, 200 duplicate)                                      |
| GET    | `/api/magic-messagegate/messages/:id`             | status and timeline                                                |
| GET    | `/api/magic-messagegate/messages`                 | the log (separate permission)                                      |
| GET    | `/api/magic-messagegate/messages/:id/replies`     | replies with number (separate permission)                          |
| POST   | `/api/magic-messagegate/consent`                  | record or revoke consent                                           |
| POST   | `/api/magic-messagegate/telegram-link`            | create a Telegram link for a phone number                          |
| POST   | `/api/magic-messagegate/lookup`                   | check a number (`hlr: true` for HLR)                               |
| POST   | `/api/magic-messagegate/capabilities`             | free summary: valid, active, WhatsApp, RCS                         |
| POST   | `/api/magic-messagegate/templates/render`         | render a template without sending                                  |
| GET    | `/api/magic-messagegate/templates`                | templates and their approval (separate permission)                 |
| PUT    | `/api/magic-messagegate/templates/:key/:language` | create or change a template for all channels (separate permission) |
| POST   | `/api/magic-messagegate/templates/:id/submit`     | hand a template in for approval (separate permission)              |
| GET    | `/api/magic-messagegate/inbound`                  | inbound messages (separate permission)                             |
| GET    | `/api/magic-messagegate/inbound/:id/media`        | an inbound file (or `?as=base64`)                                  |
| POST   | `/api/magic-messagegate/inbound/:id/reply`        | answer on the same channel                                         |
| GET    | `/api/magic-messagegate/conversations/:contactId` | inbound and outbound history                                       |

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

**Appointment confirm or cancel with buttons.** Send a template for all channels with two answers (values `appt_yes`, `appt_cancel`). Then:

```js
strapi.eventHub.on('messagegate.message.received', async ({ inboundId, buttonPayload, replyTo }) => {
  if (!buttonPayload?.startsWith('appt_') || !replyTo) return; // a tap, or "1" by SMS
  // The reference you passed as metadata when sending; it stays the same on every channel.
  const { metadata } = await strapi.plugin('magic-messagegate').service('messages').get(replyTo);
  const appointment = await findAppointment(metadata.appointmentId);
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
| Twilio   | until deleted                            | your `maxMb`                               | basic auth; SMS (MMS), RCS and WhatsApp               |
| seven.io | –                                        | –                                          | inbound SMS text only (no media documented)           |

Downloads stop at `inboundMedia.maxMb` (25 MB) while streaming, accept only allowed types, compare the first bytes with the type, remove EXIF location data from JPEG and PNG, and store the file in the media library folder **MessageGate inbound** (works with S3, Cloudinary and every other upload provider). Set **Inbound files → Do not store** to keep only metadata. Inbound messages and their files are deleted after 90 days (Settings → Inbox and files) and with a GDPR erasure; the GDPR export includes them.

## Configuration

`config/plugins.js` holds the infrastructure settings. Business settings are edited in **MessageGate → Settings** and stored in the database.

| Option                                    | Default                   | Description                                                                     |
| ----------------------------------------- | ------------------------- | ------------------------------------------------------------------------------- |
| `encryptionKey`                           | env fallback (see above)  | Key for secrets and phone numbers at rest                                       |
| `publicUrl`                               | `server.url`              | Public base URL used to build webhook URLs                                      |
| `defaultCountry`                          | `DE`                      | Country for numbers written without `+`                                         |
| `defaultNotAfterHours`                    | `24`                      | Deadline for messages without `notAfter`                                        |
| `worker.enabled`                          | `true`                    | Set `false` on a process that should not send (for example web-only)            |
| `worker.intervalMs`                       | `5000`                    | How often each process looks for due messages; it then works until none is left |
| `worker.batchSize` / `worker.concurrency` | `25` / `10`               | Messages per claim / sent in parallel per process                               |
| `worker.leaseMs`                          | `120000`                  | How long a claimed message stays reserved                                       |
| `retry.delaysMs`                          | `[60000, 300000, 900000]` | Waits before retries 1 to 3                                                     |
| `retry.jitter`                            | `0.2`                     | Random spread of the waits (±20 %)                                              |
| `contentApi.allowUsersPermissions`        | `false`                   | Let users-permissions logins call the Content API                               |
| `rateLimits.sendPerMinute`                | `600`                     | Content API sends per API token, shared by all processes                        |
| `rateLimits.lookupPerMinute`              | `30`                      | Content API lookups per caller                                                  |
| `rateLimits.templatesPerMinute`           | `60`                      | Content API calls that list, change or submit templates, per token              |
| `rateLimits.webhookPerMinute`             | `1200`                    | Webhook requests without a valid signature, per account                         |
| `rateLimits.adminWritePerMinute`          | `60`                      | Admin write actions per admin user                                              |
| `rateLimits.inboundPerMinute`             | `300`                     | Content API reads of inbound messages and files per token                       |
| `rateLimits.downloadPerMinute`            | `60`                      | Signed file downloads per IP                                                    |
| `providers.mode`                          | `live`                    | `sandbox`: in-process fake providers for tests (see below)                      |
| `outgoingWebhooks.allowPrivateHosts`      | `false`                   | Development only: allow a local outgoing webhook receiver                       |
| `providers.meta.graphVersion`             | `v26.0`                   | Pin a Graph API version, for example `v25.0`                                    |
| `providers.meta.embeddedSignup`           | none                      | `appId`, `configId`, `appSecret`, `verifyToken` for Connect with Meta           |
| `providers.<name>.timeoutMs`              | built in                  | Request timeout per provider (100 to 60000)                                     |

**Settings page** (defaults in brackets): default country (DE), consent required (on), opt-out keywords, channel order (RCS → WhatsApp → Telegram → SMS; a saved order stays as it is, SMS has to be last), next channel without a delivery report (off), up to 50 routing rules by template, tag or country, e-mail fallback through Magic Mail (off), paid lookups: Twilio line type and seven.io HLR (off, 30-day cache, 500 per month), stop sends to unassigned numbers (off), inbox retention (90 days), time to match replies without a quote (72 hours), inbound files (media library, 25 MB), SMS download links (72 hours), outgoing webhook (off), retention (messages 90 days, webhook receipts 7 days), keep sent texts (on).

### Sandbox for tests and CI

```js
// config/env/test/plugins.js
const { sandboxConfig } = require('strapi-plugin-magic-messagegate/testing');
module.exports = { 'magic-messagegate': { enabled: true, config: sandboxConfig() } };
```

In sandbox mode no message leaves the server. Test numbers decide the outcome: `+4915550000002` is read, `+4915550000003` is not on WhatsApp (falls back), `+4915550000004` can't receive RCS, `+4915550000005` stays undelivered, `+4915550000007` ends uncertain, `+4915550000008` is an unassigned number, `+4915550000009` is held by Meta (template pacing), `+4915550000010` never gets a delivery report; every other number is delivered. `sandbox.simulateInbound({ to, text, buttonPayload, media: { mime, size } })` (or `POST /api/magic-messagegate/sandbox/inbound`) feeds replies and files into your automations (an SMS with the text `2` counts as the second answer of the last question), and `drain(strapi)` runs the workers right away. The full table is in [AGENTS.md](https://github.com/Schero94/Magic-MessageGate/blob/main/AGENTS.md#sandbox-tests-and-ci).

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

For the Content API, tick the MessageGate actions on the API token. The inbound routes (`inbound-api`), the message log (`log-api`) and changing templates (`template-api`) are separate actions, so a token that only sends cannot read replies, numbers or texts, and cannot change a template.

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

The load test: 200 contacts get one message at the same moment. A quarter of them ends on each channel, so the cascade makes 450 provider requests. Then all 200 answer at once, and every webhook arrives twice. Nothing was lost, nothing was sent twice, and every answer was linked to its message and number. The providers were local fakes that need 100 ms per request; the times come from one laptop with default settings.

| Database   | Processes | All 200 reached | All 200 answers stored |
| ---------- | --------- | --------------- | ---------------------- |
| SQLite     | 1         | 17.3 s          | 0.7 s                  |
| SQLite     | 4         | 13.0 s          | 0.8 s                  |
| PostgreSQL | 1         | 13.9 s          | 0.4 s                  |
| PostgreSQL | 4         | 9.5 s           | 0.5 s                  |

With `worker.intervalMs: 250` it takes 5 to 13 seconds. Real providers add their own limits: Telegram allows about 30 messages per second per bot, and Twilio and Meta set limits per sender.

Strapi creates and changes database tables at startup. For the first deploy, and for updates that change tables, start **one** replica first, then scale up.

## Costs

MessageGate is free (MIT). The providers charge you: Meta per delivered WhatsApp template message, and since 2026-10-01 also for utility templates inside the 24-hour window and for service messages beyond 1,000 per number and month ([pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)). Through Twilio, you pay the same price plus Twilio's fee for each message, sent or received ([pricing](https://www.twilio.com/en-us/whatsapp/pricing)). MessageGate's cost estimate counts template categories only. RCS is billed per message by Twilio, SMS per message by seven.io or Twilio, line-type lookups by Twilio ([Lookup pricing](https://www.twilio.com/en-us/user-authentication-identity/pricing/lookup)) and HLR checks by seven.io (0.01 EUR each on the [seven.io price list](https://www.seven.io/en/prices/)). Lookups are cached for 30 days, and the monthly budget stops them when it is used up. Telegram is free. The sandbox costs nothing.

## FAQ

**Can MessageGate check whether a number has WhatsApp or RCS before sending?**
No. Neither Meta's Cloud API nor Twilio offers a lookup for it. MessageGate learns it from the first send and moves on to the next channel. For RCS, Twilio checks the device itself when it sends, but only with its own SMS fallback on (MessageGate's "Let Twilio fall back to SMS"); MessageGate sends `rcs:` numbers, which turns that fallback off, so its own chain decides. Error 63036 can be temporary (phone off or offline), so a learned "not RCS capable" expires. Unofficial WhatsApp checks are not used.

**Why does SMS always come last?**
An SMS reaches almost every phone, so a channel after it would hardly ever be used. It also has the fewest features: no buttons, no files, and every part costs money. If your saved order has SMS earlier, it keeps working; Settings offers to move it to the end.

**Can a Telegram bot write to a phone number?**
No. A bot can only write to people who started it ([Bot FAQ](https://core.telegram.org/bots/faq)). Contacts link their chat once through a link from MessageGate; everyone else is skipped on Telegram.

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

**Does WhatsApp also work without a Meta app?**
Yes, through Twilio. You register the number in the Twilio Console and pay Twilio: Meta's price plus a fee per message. Everything else in MessageGate stays the same: templates, buttons, replies, delivery and read receipts. [Both ways compared](#whatsapp).

**Can I switch from Meta to Twilio later?**
Yes. Connect the Twilio account, submit your templates once more with it and make it the default. Your templates, contacts and code stay as they are. To keep the same phone number, move it to Twilio first; it cannot be connected to both at once.

**Can I connect my personal WhatsApp number?**
No. Only a WhatsApp Business App number (coexistence, with Meta's Cloud API) or a new number can be connected through the official API.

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
