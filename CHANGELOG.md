# Changelog

# [1.7.0](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.6.0...messagegate-v1.7.0) (2026-12-29)

### What's in this release

Write a message once and send it on every channel. A template can now have answer buttons, a list, a question, links, a call button and a code to copy, and each channel shows it in its own form: a rich card on RCS, a template with buttons on WhatsApp, buttons or a real poll on Telegram, numbered answers by SMS. MessageGate tries RCS, WhatsApp, Telegram and SMS in this order until one reaches the contact, and every answer arrives in the same form.

WhatsApp now also works through Twilio, without a Meta app. Meta's Cloud API stays as it is, and you can connect both.

Accounts, settings and templates can now also come from your code instead of the admin.

### Do I need to do anything?

The database updates itself on the first start. With several Strapi instances, start one first and the others after it.

* **Channel order.** If you never saved the settings, automatic messages now go RCS → WhatsApp → Telegram → SMS instead of WhatsApp → RCS → SMS. This only matters for templates that exist on several of these channels, with a connected account and consent. To keep the old order, move WhatsApp to the top in **Settings** and save. An order you saved stays as it is.
* **Telegram votes.** Run **Test connection** once on each connected bot. Until then, MessageGate sends questions with buttons, because Telegram would not report the votes.
* **Load.** Each process now sends up to 10 messages at once instead of 2, and keeps going until none is left. If your server or database is small, set `worker.batchSize: 10` and `worker.concurrency: 2` in `config/plugins.js` for the old values.
* **WhatsApp through Twilio.** If you ever go back to an older version, deactivate this account first. Older versions don't know it and would send its messages as SMS.

### Features

* messages for all channels, WhatsApp through Twilio, set up from code ([#60](https://github.com/Schero94/Magic-MessageGate/issues/60)) ([3d9e0cb](https://github.com/Schero94/Magic-MessageGate/commit/3d9e0cb64f822df61ae95ad29a0cf57c91605b28))

### Added

* **Templates for all channels.** One editor for the text, the answers and the buttons, with a preview per channel and a note where a channel shows something differently. A single channel can have a shorter text. Existing templates can be extended to the other channels.
* **Answers from every channel.** A tap, a vote in a Telegram poll and an SMS with "2" arrive as the same answer, with the same value for your code. In the chat, an SMS answer shows the chosen option and what the contact typed.
* **Telegram:** polls whose votes are assigned to the contact, buttons with links and codes to copy, and templates with a photo or a PDF.
* **WhatsApp:** call buttons in templates, a fixed code in the copy button, and lists and link buttons within 24 hours of a message from the contact.
* **RCS:** up to 11 buttons on a card instead of 4.
* **WhatsApp through Twilio.** Choose **WhatsApp with Twilio** under **Accounts → Connect a channel**. If Twilio already sends your SMS or RCS, only the WhatsApp number is needed. Templates, buttons, lists, files, replies, delivery and read receipts work as with Meta, and your code stays the same.
* **Two providers for WhatsApp.** Each keeps its own copy of a template, so submit it once for each; the editor shows both states. If the first account can't send, the other one does.
* **Set up from code.** Describe accounts, settings and templates in `bootstrap` with `accounts.define`, `settings.update` and `templates.define`. MessageGate creates what is missing, changes what differs and leaves the rest alone, also when several instances start at once.
* **More services for your code:** create, change, submit and sync templates, manage accounts, read analytics, export or erase a contact, lift a block and mark a conversation as done.
* **Templates over the Content API:** list them, create or change one with `PUT /templates/:key/:language`, and submit it for approval. Custom API tokens need the new `template-api` permissions; tokens with full access can use these routes right away.
* For your code: templates have `approvals` with the state at each provider, and `messagegate.template.status-changed` carries `provider: 'twilio'` for a copy at Twilio.
* **Files without text.** `attachment` no longer needs a `text`. WhatsApp through Twilio can't show text next to a PDF or a video: send the two one after the other. Together they go through Meta or the next channel, or the message is refused, so that no text gets lost.
* **Next channel without a delivery report** (Settings, off by default). If RCS or WhatsApp accept a message but report no delivery in time, the next channel follows. The contact can then get the message twice, for example when the phone was only off. `fallbackAfterMinutes` sets the time for a single message.
* The message details list the channels that were skipped, with the reason, and when the next channel takes over. When no channel is left, they say so.
* The settings explain for each channel what is known before sending and what only the attempt shows.
* For tests: the sandbox number `+4915550000010` never gets a delivery report, and `simulateInbound({ channel: 'sms', text: '2' })` answers the last question.

### Changed

* A second account on a channel no longer becomes the default when you connect it. Before, it took over the channel.
* SMS has to be the last channel in a new or changed order. If a saved order has SMS earlier, it keeps working, and the settings offer to move it.
* Defaults: `worker.batchSize` 25 (before 10), `worker.concurrency` 10 (before 2), `rateLimits.sendPerMinute` 600 (before 120).
* The webhook rate limit only counts requests without a valid signature. Before, it could refuse real delivery reports from Twilio, seven.io and Telegram when many arrived at once.

### Fixed

* Changing one field of an account reset the others: editing it in the admin set its priority and its limits back, among them the 20 messages per second of a WhatsApp Business App number.
* Settings with a value this version doesn't know, for example after going back to an older version, fell back to the defaults altogether. Now only that value does.
* After new credentials for an account, its status showed the last test of the old ones.
* **Retry** on a failed message asks first when another channel took over. Before, the contact could get the message twice. In code, `messages.retry()` then needs `confirmDuplicateRisk: true`.
* When a channel could not show a message, for example because a value was missing or the text was too long, the remaining channels were not tried.
* A delivery report that arrived before the provider had answered the send request was lost, so the message stayed on "sent". When "delivered" and "read" arrived at the same moment, one of them could be lost.
* A database error while a delivery report came in could make MessageGate treat it as already known. It now asks the provider to send it again.
* With two Twilio accounts, one could change the status of the other's messages.
* If a process stopped right after a message had failed, the next channel was never tried.
* A contact who had stopped WhatsApp marketing messages stayed blocked for them. Revoking the WhatsApp consent and granting it again now ends the stop.
* Under load, Telegram messages could be held back longer than the limits require.
* Variables in the link buttons of RCS cards were not filled in.
* When a provider refused a request, for example submitting a template, the admin only said "Something went wrong". It now shows the reason.
* Screen readers read out the explanation in the dialog that submits a template.
* The log and the chat showed WhatsApp formatting as characters, such as `*bold*`.

# [1.6.0](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.5.0...messagegate-v1.6.0) (2026-12-29)

### What's in this release

The inbox now looks and works like a messenger. All conversations are on the left with the last message and the number of unread ones, the open one is a chat on the right: the contact's messages on one side, yours on the other, with ticks for sent, delivered and read.

### Do I need to do anything?

Nothing is required, and the database does not change.

### Features

* messenger inbox with one chat per contact ([#59](https://github.com/Schero94/Magic-MessageGate/issues/59)) ([d9b7ab1](https://github.com/Schero94/Magic-MessageGate/commit/d9b7ab12abe889dbb9acec38f53480fe1fe0585c))

### Added

* **Messenger inbox.** One entry per contact instead of one per message, sorted by the latest activity in either direction. Filter by unread, not done or channel, or find a contact by phone number. On phones the list and the chat each fill the screen.
* **Chat.** Messages are grouped by day and sender, photos and files show inside the bubbles, and a line marks where the new messages start. Enter sends, Shift + Enter starts a new line, and unsent text stays when you switch conversations. When WhatsApp no longer allows free text, the text field gives way to a button that sends a template.
* A message that was not delivered says so in the chat and links to the reason in the message log.
* **Mark as done** finishes a whole conversation. Messages that arrive while you click stay open.
* Older messages load while you scroll up. Before, a conversation ended after 200 messages.
* For your code: `conversations.list()` returns the conversations with their last message and unread count. `conversations.history()` and `GET /api/magic-messagegate/conversations/:contactId` accept `until` and return `hasMore`, and sent messages carry `buttons`, `attachment` and `errorCode`.

### Changed

* Contacts show full phone numbers to admins who may read contacts. Masked numbers such as `+491•••07` could belong to several people.
* Consent in the contact details says Yes or No instead of True or False.

### Security

* A conversation no longer shows the text of messages that are not kept. Until now, a one-time code or a message sent with `logText: false` was readable there until it was delivered, for admins with **Inbox: read** and for API tokens with access to conversations.

# [1.5.0](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.4.6...messagegate-v1.5.0) (2026-12-29)

### What's in this release

You can now see who got which message, what it said and what they answered, in the admin panel and through the API. Replies show the number they came from and the message they belong to. Templates start from ready texts, show a live preview while you write, and can be copied to another language or channel.

### Do I need to do anything?

Nothing is required, and the database updates itself on the first start. With several Strapi instances, start one first and the others after it.

Two defaults are worth a look:

* **The text of sent messages is now kept.** It is stored encrypted and deleted with the message (90 days by default). To keep no texts, switch off **Settings → Data retention → Keep sent texts**, or send single messages with `logText: false`. One-time codes from templates are never kept. MessageGate cannot recognise a code in free text, so send those with `logText: false`.
* **`replyTo` can now be a match by time.** Few people quote the message they answer. On WhatsApp and Telegram, such a reply is now linked to the last message sent to that contact, as was already the case for SMS and RCS. The new field `replyMatch` says how sure the link is: `quoted` is certain, `recent` is a match by time.

### Features

* message log with replies, a template builder and log routes for the Content API ([#58](https://github.com/Schero94/Magic-MessageGate/issues/58)) ([5b41f61](https://github.com/Schero94/Magic-MessageGate/commit/5b41f610f40a5e6b8994c9a6b6a2e075b589197c))

### Added

* **Message log.** The Messages page shows the recipient, the text, the delivery status and the replies of every message. Filter by reply, status, template, channel, date or phone number. The details list every reply with its number, the account that received it, and a link to the conversation. Messages sent before this version show no text, because it was not kept.
* **CSV export** of the filtered message list, for admins with the permissions to read messages and export contacts.
* **Content API for the log.** `GET /api/magic-messagegate/messages` lists messages with number, text, status and reply count; `GET /api/magic-messagegate/messages/:id/replies` returns the replies to one message. Custom API tokens need the new permissions `log-api.list` and `log-api.replies` for them; full-access tokens can use them right away.
* **Template builder.** New templates start from a ready text (order shipped, appointment reminder, payment reminder, ready for pickup, feedback request) or empty. Variables are inserted with a button and get their own list, the preview updates while you type, and the editor lists every language and channel version of a template and adds new ones from the current text.
* The template list shows how often each template was sent and answered in the last 30 days, and Analytics shows the reply rate in total, per channel and per template.
* The inbox shows which message each reply answers, and finds messages by phone number.
* `logText` in the send input, `replyMatch`, `repliedMessage` and `account` in inbound messages and in the reply event, and `replyTo` as a filter for inbound messages.

### Changed

* Admins who may read contacts see full phone numbers in Messages and Inbox. Everyone else still sees masked numbers, now also in the conversation view.
* On small screens, Contacts and Analytics show cards instead of a table that is cut off, and the list filters fold behind **More filters**.
* Sending to a contact without consent now says so in the send dialog and links to the contact.
* The template search finds names as well as keys.

### Fixed

* Saving a new template no longer asks whether to leave the page.
* A phone number in a filter keeps its `+` when the page is reloaded or opened from a link.

### Security

* Sent texts are stored with the same encryption as credentials and phone numbers, and are deleted when a contact is erased.
* Reply texts are returned only to admins who may read the inbox. Without that permission, only the number of replies is shown.

## [1.4.6](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.4.5...messagegate-v1.4.6) (2026-12-28)

### What's in this release

This release is tested on Strapi 5.68.0 with Design System 2.7.0. The plugin code is the same as in the previous release; it now requires `libphonenumber-js` 1.13.19 or newer.

### Do I need to do anything?

Nothing is required for the plugin. Strapi 5.68.0 itself contains security fixes, so updating Strapi is recommended.

### Bug Fixes

* **compat:** support Strapi 5.68 and update dependencies ([#57](https://github.com/Schero94/Magic-MessageGate/issues/57)) ([f144245](https://github.com/Schero94/Magic-MessageGate/commit/f144245dadeab47bbc80d90acf6597eed6108c93))

### Changed

* Runtime dependencies are raised to their current versions: `libphonenumber-js` 1.13.19. Each was at least seven days old, and its npm registry signature was verified.
* Development and CI run on Strapi 5.68.0 (`@strapi/strapi`) and `@strapi/design-system`/`@strapi/icons` 2.7.0, the versions the Strapi 5.68 admin ships. Peer ranges are unchanged, so older supported Strapi versions keep working.
* Releases are built with semantic-release 26 and its current plugins on Node.js 26. This concerns the release job only; the Node.js range of the plugin is unchanged.

## [1.4.5](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.4.4...messagegate-v1.4.5) (2026-12-09)

### What's in this release

The plugin now asks for `libphonenumber-js` 1.13.18 or newer (newer phone number metadata) and is tested against Strapi 5.66.0 with Design System 2.5.0.

### Do I need to do anything?

Nothing to do. `npm update strapi-plugin-magic-messagegate` installs the newer `libphonenumber-js` with it.

### Bug Fixes

* **deps:** raise libphonenumber-js to 1.13.18 and test on Strapi 5.66 ([#45](https://github.com/Schero94/Magic-MessageGate/issues/45)) ([8f3eb4f](https://github.com/Schero94/Magic-MessageGate/commit/8f3eb4f66ae36c949b10a3ba2fb33057b29dae51))

Release type: patch (`fix(deps)`). No breaking change.

### Changed

* Raised the floor of the runtime dependency `libphonenumber-js` ^1.13.17 → ^1.13.18 (the version CI tests, phone number metadata of 2026-12-03). `zod` already was at the newest version. `peerDependencies` unchanged: Strapi `^5.38.0` and Design System `^2.2.0` stay supported.
* Development and CI now run on Strapi 5.66.0 and `@strapi/design-system`/`@strapi/icons` 2.5.0 (the Design System that Strapi 5.66.0 ships). Among the components, Design System 2.4 and 2.5 only change the `Alert` close button (it renders only with `onClose`). MessageGate's admin uses its own `Notice` instead of `Alert`, so nothing in the admin changes.
* Development tooling: `eslint-config-prettier` 10.2.0, `globals` 17.15.0, `prettier` 3.10.2, `styled-components` 6.7.0.

### Removed

* Three scoped overrides that Strapi 5.66.0 made redundant: `@strapi/content-manager` → `dompurify` (Strapi now pins 3.5.0), `@strapi/data-transfer` → `ws` (Strapi now pins 8.23.0) and `@microsoft/api-extractor` → `minimatch` (api-extractor 7.61.0 asks for `~11.0.9`, which resolves to the fixed 11.0.12). The `tar`, `glob`, `rimraf` and the other `minimatch` overrides stay, because Strapi 5.66.0 still pins the affected versions.

## [1.4.4](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.4.3...messagegate-v1.4.4) (2026-12-07)


### Bug Fixes

* **deps:** patch dompurify, tar and minimatch advisories (2026-12-07) ([#43](https://github.com/Schero94/Magic-MessageGate/issues/43)) ([b357132](https://github.com/Schero94/Magic-MessageGate/commit/b357132e06b01dffbdce72dc340909399be98f5c))


### Security (development dependencies only, no change to the published package)

* `dompurify` 3.4.17 → 3.5.0 inside `@strapi/content-manager` ([GHSA-qm7q-q8h9-jg8q](https://github.com/advisories/GHSA-qm7q-q8h9-jg8q), moderate, and [GHSA-hrxw-jjj6-2g2j](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j), high: with `SAFE_FOR_TEMPLATES: true`, sanitized output can turn back into a `{{…}}` template expression when it is parsed again; fixed in 3.5.0). Scoped override `"@strapi/content-manager": { "dompurify": "^3.5.0" }`: `@strapi/content-manager` pins 3.4.17 exactly, and the newest release (5.65.0) still does. Its Wysiwyg sanitizer does not set `SAFE_FOR_TEMPLATES`, so the vulnerable path was not reachable. Remove the override once `@strapi/content-manager` depends on dompurify 3.5.0 or newer.
* `tar` 7.5.22 → 7.5.24 inside `@strapi/data-transfer` and `@strapi/cloud-cli` ([GHSA-ph3c-p786-j4rp](https://github.com/advisories/GHSA-ph3c-p786-j4rp), high: a PAX `size=Infinity` header passes validation; fixed in 7.5.24). Scoped overrides `"@strapi/data-transfer": { "tar": "^7.5.24" }` and `"@strapi/cloud-cli": { "tar": "^7.5.24" }`: both pin 7.5.22 exactly, including in 5.65.0. Remove them once Strapi depends on tar 7.5.24 or newer.
* `minimatch` 11.0.8 and 11.0.9 → 11.0.10 ([GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w), low: a `__proto__` key in the options can poison the shared matcher cache; fixed in 11.0.10). The copies under `eslint` were updated by a lockfile refresh, and the existing scoped overrides for `@strapi/cloud-cli`, `nodemon`, `@microsoft/api-extractor` and `@vue/language-core` now require `^11.0.10`.
* Not fixable here: seven further `tar` advisories (GHSA-p96f-8xj2-g85p, GHSA-rgjp-p5j7-w36x, GHSA-jmj2-9c5q-vw73, GHSA-3wwj-8j6r-q339, GHSA-4pf9-5fpx-xmr6, GHSA-6wwr-g865-f46r, GHSA-98v3-7xjr-fg83) are fixed only in tar 8. tar 8.1.4 still breaks `@strapi/data-transfer`: its backup import passes `new tar.Parser()` to `stream.pipeline()`, which tar 8 no longer supports (`ERR_INVALID_ARG_TYPE`, checked 2026-12-07). tar is only used by the development Strapi's import, export and Cloud CLI and by the `npm` CLI bundled in the release tooling. This plugin never reads tar archives. These alerts are dismissed until Strapi moves to tar 8.

## [1.4.3](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.4.2...messagegate-v1.4.3) (2026-12-01)


### Bug Fixes

* **admin:** name contacts that have no phone number ([#39](https://github.com/Schero94/Magic-MessageGate/issues/39)) ([f9f7fc2](https://github.com/Schero94/Magic-MessageGate/commit/f9f7fc27181a8febf4897b8ff6f7759742adc4a9))
* **admin:** show account send rates and name the RCS 72-hour and MMS 5 MB rules ([#41](https://github.com/Schero94/Magic-MessageGate/issues/41)) ([64568b3](https://github.com/Schero94/Magic-MessageGate/commit/64568b39b477b7bfe9961da79ccc804eab948da0))
* **admin:** show optional Twilio keys under "Advanced settings" ([#38](https://github.com/Schero94/Magic-MessageGate/issues/38)) ([f4e26ed](https://github.com/Schero94/Magic-MessageGate/commit/f4e26edcba070d44ad6d628fe052ee4f2571c9c8))
* explain Meta template statuses and accept template webhooks in sandbox mode ([#40](https://github.com/Schero94/Magic-MessageGate/issues/40)) ([69ac0d7](https://github.com/Schero94/Magic-MessageGate/commit/69ac0d7a81c29f6e40e5aa2225ab75859b0eda38))

## [1.4.2](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.4.1...messagegate-v1.4.2) (2026-12-01)


### Bug Fixes

* Twilio signature validation, seven.io DLR times and Telegram pacing ([#36](https://github.com/Schero94/Magic-MessageGate/issues/36)) ([1d08f6a](https://github.com/Schero94/Magic-MessageGate/commit/1d08f6a9295274c525eedb4a0a3f793bd54027c0))


Release type: patch (`fix:`). No breaking change.

### Fixed

* **Twilio webhook signatures** are checked like Twilio's official validator (ported from twilio-node, no new dependency): the URL with and without the default port, repeated form fields with every value, `bodySHA256` for JSON bodies, and shared webhook keys (`X-Twilio-Webhooks-Signature-Settings`, HMAC-SHA256 or SHA1). Twilio accounts have two new optional fields for the shared key ID and secret.
* The Twilio account form asks only for what every account needs: account SID, auth token, then the sender number or messaging service. The optional API key and shared webhook signing key sit under a collapsed "Advanced settings" section that opens by itself when one of them is set, stored or invalid. The sender hint no longer points "below", and the "Let Twilio fall back to SMS" hint names the 5 MB MMS limit for attachments.
* Twilio inbound webhooks get an empty TwiML `<Response/>` (`text/xml`) instead of a plain `OK`.
* Twilio error 63036 marks a number "not RCS capable" for 72 hours instead of 30 days: Twilio also uses it for a phone that is off or offline.
* With "Let Twilio fall back to SMS" on, RCS attachments larger than 5 MB (the MMS limit) are refused before sending.
* seven.io delivery reports: the `timestamp` (now Unix seconds with a fraction, `"1629785280.3369"`) sets the status time again; the old `YYYY-MM-DD hh:mm:ss` format is still read.
* **Template statuses.** The editor says what a Meta status means for sending: Flagged still sends, Paused and Disabled are not sent until Meta reinstates them, Archived is deleted by Meta after 28 days unless unarchived, In review usually takes minutes. Read-only roles and WhatsApp authentication templates get a "View" row action instead of "Edit". In sandbox mode, Meta template webhooks (`message_template_status_update`) failed with a TypeError since the REINSTATED/UNARCHIVED/LOCKED handling of 1.4.1; the sandbox adapter now carries those events, so a reinstated template returns to Approved there too.
* seven.io SMS carry `ttl` (validity in minutes) when the message deadline is shorter than seven.io's 48-hour default, so the network drops an SMS that could not be delivered in time.
* Telegram is paced as the Bot FAQ asks: one message per second per chat and 30 per second per bot by default (an account `perSecond` limit overrides the bot default).
* Account cards show the send rate where one applies ("Sends up to 20 messages per second" for Business App numbers, "Sends up to 30 messages per second, 1 per second to each chat" for Telegram), and their padding shrinks on phones. The reason for Twilio 63036 says that RCS is skipped for 72 hours, and "file too large" names the 5 MB MMS limit of RCS with Twilio's SMS fallback.
* Contract tests pin the seven.io OpenAPI at `adc5f23` and use the current webhook examples.
* **Contacts without a phone number** (WhatsApp username or user ID only) are named as such in Contacts, Messages and the message and contact details ("WhatsApp username, no phone number" / "WhatsApp user ID, no phone number"); the Contacts column is called "Contact" and the number check says "No phone number" instead of "Not checked". Long usernames wrap (or are shortened in the Inbox contact button) instead of pushing the table actions out of view at 1024 to 1280 px. The contact dialog shows when a contact stopped WhatsApp marketing messages and explains the WhatsApp block (error 130403) instead of the raw `whatsapp_blocked`. Row actions name the contact ("Open @anna").

## [1.4.1](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.4.0...messagegate-v1.4.1) (2026-12-01)


### Bug Fixes

* Embedded Signup v5, Graph API v26.0, authentication templates ([#35](https://github.com/Schero94/Magic-MessageGate/issues/35)) ([39202fa](https://github.com/Schero94/Magic-MessageGate/commit/39202fa30d334fa02097c26d059b7b5d1fed3360))

Release type: patch (`fix:`). No breaking change.

### Fixed

* **Embedded Signup v5.** Embedded Signup v2 and v3 reached their end of life on 2026-10-15. The wizard now launches v5 (`extras: { version: 'v5' }`; WhatsApp Business App onboarding is on by default, so `featureType` and `sessionInfoVersion` are no longer sent) and reads the WhatsApp Business Account id from v5's `messaging_account_ids` as well as v4's `waba_id`.
* **Graph API v26.0.** The default Graph API version moved from v23.0 to v26.0 (newest; v23.0 ends on 2027-10-08), for the server and for `FB.init`. Pin another version with `providers.meta.graphVersion`. MessageGate never read the `conversation` object that v24.0 removed from status webhooks. Meta's official OpenAPI still covers only v23.0; the contract tests keep it (see `docs/contract-tests.md`).
* **WhatsApp authentication templates.** Meta presets their text (security recommendation, code expiry, one OTP button), so a template built in the editor was always rejected. The editor no longer offers the category for WhatsApp (`AUTH_TEMPLATE_FROM_META`); "Sync templates" imports authentication templates from WhatsApp Manager, and sending puts the code (at most 15 characters) into the body and the OTP button, as Meta documents.
* Coexistence (WhatsApp Business App) numbers connected through Embedded Signup get a rate limit of 20 messages per second, Meta's fixed throughput for them. The README lists the extra webhook fields Meta asks for (`account_update`, `history`, `smb_app_state_sync`, `smb_message_echoes`).
* The Embedded Signup code is valid for 5 minutes, not 30 seconds (comments). Links to Meta's coexistence guide point to its current address.

### Migration

* An app that pinned `providers.meta.graphVersion` keeps its version. Apps without a pin call v26.0 after the update.
* WhatsApp `AUTHENTICATION` templates created in the editor by earlier versions (Meta rejected them) can no longer be submitted or edited; delete them, create the template in WhatsApp Manager and run "Sync templates" on the account.

# [1.4.0](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.3.2...messagegate-v1.4.0) (2026-12-01)


### Features

* WhatsApp users without a phone number, plus WhatsApp fixes ([#34](https://github.com/Schero94/Magic-MessageGate/issues/34)) ([1a84d5e](https://github.com/Schero94/Magic-MessageGate/commit/1a84d5ea872dc6823c6eb76da0721b6e74f422c2))


Release type: minor (`feat:`, WhatsApp business-scoped user IDs). No breaking change; the schema change is additive.

### Added

* **WhatsApp users without a phone number (business-scoped user IDs).** Since April 2026 Meta omits `from` and `wa_id` for users with a username; `from_user_id` and `contacts[].user_id` (BSUID) are always present. MessageGate no longer drops these messages: it stores the contact by its BSUID and username (both encrypted, looked up by keyed hash), shows it as `@username` (`waHandle`) in the admin, and replies with Meta's `recipient` field instead of `to`. A BSUID that arrives together with a phone number joins the phone contact. WhatsApp authentication templates need a phone number (`PHONE_REQUIRED`); Meta error 131062 has its own explanation.
* Meta `system` messages `user_changed_number` and `user_changed_user_id` update the contact's phone number and BSUID.
* The Meta `user_preferences` webhook (marketing stop and resume) is handled. Subscribe the Meta app to the `user_preferences` field.

### Fixed

* Meta webhooks up to 3 MB are accepted (body limit 4 MiB for `/webhooks/meta/…`; other providers keep 512 KB).
* Template status events `FLAGGED`, `LOCKED`, `REINSTATED` and `UNARCHIVED` are handled. A flagged template is stored as `FLAGGED` and can still be sent; after `REINSTATED`, `UNARCHIVED` or `LOCKED` the template is read again from Meta, so it no longer stays `PAUSED`, `DISABLED` or `ARCHIVED`. The template sync no longer turns unknown statuses into `PENDING`.
* Meta error classes: 131048 (spam or quality restriction) is no longer retried and marks an account problem; 131016, 131057 and 133004 are retried as temporary; 131049 (marketing message held back) is retried after 6 hours inside the message deadline; 131050 records a marketing stop (marketing templates then fail early with `MARKETING_STOPPED`, other templates still send); 130403 suppresses WhatsApp for the contact (reason `whatsapp_blocked`).
* The 24-hour WhatsApp window is tracked per business phone number. An inbound SMS, Telegram or RCS message no longer closes it, and free text goes out through the number the contact wrote to (`WINDOW_CLOSED` for another number).
* Error 131026 no longer marks a contact unreachable forever: the mark expires after 30 days and is cleared by an inbound WhatsApp message or a delivery.
* Reply buttons need unique ids and titles (`INVALID_REQUEST`, field `buttons`).
* Meta retries webhooks for 7 days (not 36 hours): `retention.receiptDays` is at least 7. Stored settings with fewer days are raised to 7 when read.
* Signature-valid Meta webhook POSTs no longer count against `rateLimits.webhookPerMinute`, so a busy number is not answered with 429.

### Migration

Nothing to do. On start, MessageGate adds the columns `wa_user_hash`, `wa_user_sealed`, `wa_username_sealed`, `wa_inbound_at` and `wa_marketing_stop_at` to `mg_contacts` and the table `mg_wa_windows` (schema version 3), and copies the last inbound WhatsApp time of existing contacts so open windows stay open. Optionally subscribe the Meta app to `user_preferences`.

## [1.3.2](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.3.1...messagegate-v1.3.2) (2026-12-01)


### Bug Fixes

* **deps:** raise runtime dependency floors and ship the 2026-12-01 security fixes ([#33](https://github.com/Schero94/Magic-MessageGate/issues/33)) ([627f604](https://github.com/Schero94/Magic-MessageGate/commit/627f60462a37d8341d5f2ded88f9777a55a262b6))


Release type: patch (`fix(deps)`).

### Changed

* Raised the floor of the runtime dependency `libphonenumber-js` ^1.13.15 → ^1.13.17 (the version CI tests, newer phone number metadata). `zod` already was at the tested version. `peerDependencies` unchanged.

### Security

* **Ships with this release.** No runtime dependency of MessageGate had an advisory. This release publishes the notes below and the raised `libphonenumber-js` floor.
* **Reaches your Strapi app only through its own lockfile.** These packages come from Strapi itself, not from a range this plugin sets, so a new plugin version cannot move them:
  * `cross-spawn` ≥ 7.1.0 (critical, Windows only): `@strapi/utils` → `execa@5.1.1` → `cross-spawn ^7.0.3` already allows the fix. Run `npm update cross-spawn` in the app.
  * `ws` ≥ 8.23.0 in the Strapi transfer CLI: `@strapi/data-transfer` (a dependency of `@strapi/strapi`) pins `ws` 8.21.2 exactly, up to 5.64.0, so `npm update ws` does not reach it. The app can add the same scoped override as this repository, `"overrides": { "@strapi/data-transfer": { "ws": "^8.23.0" } }`, to its own `package.json` until Strapi raises the pin.
  * `glob` and `minimatch` pinned by `@strapi/core`, `@strapi/admin` and `@strapi/cloud-cli`: the same applies. The scoped `overrides` below can be copied into the app's `package.json`.
  npm reads `overrides` only in the root project, so the overrides in this repository fix its own development tree and never reach an app that installs the plugin.
* **Development and CI only** (no effect on an install): `terser` (build tooling), the `minimatch` copies in the build tooling of `@strapi/sdk-plugin`, and the `npm` CLI bundled in semantic-release.

Details per advisory:

* `cross-spawn` 7.0.6 → 7.1.2 by lockfile refresh ([GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), critical: command injection on Windows when spawning batch files; fixed in 7.1.0). Development only (`@strapi/strapi`, `@strapi/utils` → `execa`, `cross-env`, eslint, semantic-release and `@strapi/sdk-plugin`). `execa`'s range `^7.0.3` already allows 7.1.x, so a Strapi app picks up the fix from its own lockfile with `npm update cross-spawn`.
* `glob` 13.0.6 → 14.0.7 ([GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c), moderate: `ignore` patterns lack the `braceExpandMax` limit; affected 13.0.5 to 14.0.5, fixed only in 14.0.6, with no fixed 13.x). Two scoped `overrides` in `package.json`, both for the development Strapi used by build and tests:
  * `"@strapi/core": { "glob": "^14.0.7" }`: `@strapi/core` 5.63.0 pins `glob` 13.0.6 exactly, and the newest release (5.64.0) still pins 13.0.7. `@strapi/core` only calls `glob(pattern, { cwd })` in its file loader, with the patterns `*/*.*(js|json)`, `**/content-types/**/schema.json` and `**/strapi-server.js`; glob 13.0.6 and 14.0.7 return the same files for them. Remove the override once `@strapi/core` depends on glob 14.0.6 or newer.
  * `"@strapi/admin": { "rimraf": "^6.1.4" }`: `@strapi/admin` pins `rimraf` 6.1.3, which depends on `glob` ^13. rimraf 6.1.4 depends on glob ^14. Remove the override once `@strapi/admin` depends on rimraf 6.1.4 or newer.
* `minimatch` 11.0.1 → 11.0.10 inside `@strapi/cloud-cli` ([GHSA-cf2h-pxjq-68xw](https://github.com/advisories/GHSA-cf2h-pxjq-68xw), high: quadratic compile time for long wildcard patterns; affected 11.0.0 to 11.0.6, fixed in 11.0.7). Scoped override `"@strapi/cloud-cli": { "minimatch": "^11.0.7" }` in `package.json`, for the development Strapi only: `@strapi/cloud-cli` 5.63.0 pins `minimatch` 11.0.1 exactly, and the newest release (5.64.0) still does, so a lockfile refresh cannot reach the fix. `@strapi/cloud-cli` only calls `minimatch(path, pattern, { matchBase: true, dot: true })` to skip ignored files when it packs a project for a Strapi Cloud deploy. 11.0.10 has the same exports and options; it only drops Node 18 from `engines`, which this repo does not support anyway. Remove the override once `@strapi/cloud-cli` depends on minimatch 11.0.7 or newer.
* `minimatch` 9.0.9, 10.2.3 and 10.2.6 → 11.0.10 ([GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4), moderate: `minimatch.escape()` output can match more or less than the literal input; affected 7.4.0 to 11.0.7, fixed only in 11.0.8, with no fixed 9.x or 10.x). Three scoped `overrides` in `package.json`, all for build tooling pulled in by `@strapi/sdk-plugin` (development only), because no parent release reaches the fix:
  * `"nodemon": { "minimatch": "^11.0.8" }`: nodemon 3.1.14, the newest release, depends on `minimatch` ^10.2.1.
  * `"@microsoft/api-extractor": { "minimatch": "^11.0.8" }`: api-extractor pins `minimatch` 10.2.3 exactly, and the newest release (7.60.2) still does. It comes in through `vite-plugin-dts` 4.5.4.
  * `"@vue/language-core": { "minimatch": "^11.0.8" }`: `vite-plugin-dts` 4.5.4 (the newest 4.x, which `@strapi/sdk-plugin` requires) pins `@vue/language-core` 2.2.0, which depends on `minimatch` ^9.0.3.
  All three only call the named `minimatch(path, pattern)` function, which 11.x keeps unchanged; 11.x drops the `AST` and `makeRe` exports, which none of them uses, and none of them calls `escape()`. The same copies were also below the older [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) fix (11.0.1), which this clears too. Remove each override once its parent depends on minimatch 11.0.8 or newer.
* `terser` 5.51.2 → 5.51.4 by lockfile refresh ([GHSA-6jpm-p5cq-9q44](https://github.com/advisories/GHSA-6jpm-p5cq-9q44), moderate: the `sourcesContent` of an input source map leaks into the output even with `includeSources: false`; fixed in 5.51.3). Build tooling only (vite and the webpack minimizer of the development Strapi); every dependent range (`^5.x`) already allows the fix.
* `ws` 8.21.2 → 8.23.1 ([GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), high: memory exhaustion through unbounded automatic pong responses; fixed in 8.23.0). Development only: `@strapi/data-transfer` (the development Strapi's transfer CLI) pins `ws` 8.21.2 exactly, and the newest release (5.64.0) still does. Scoped override `"@strapi/data-transfer": { "ws": "^8.23.0" }` in `package.json`. `webpack-bundle-analyzer` (`^8.19.0`) shares the same copy. Remove the override once `@strapi/data-transfer` depends on ws 8.23.0 or newer.
* Not fixable here, `react-router` 6.30.6 ([GHSA-7m2v-44vx-v55w](https://github.com/advisories/GHSA-7m2v-44vx-v55w), moderate: open redirect through a tab character in `redirect()` paths; affected 6.4.0 to 7.18.2, fixed only in 7.18.3 and 8.3.1, with no fixed 6.x). Strapi 5's admin requires `react-router-dom` 6, so it stays on 6.30.6 (development dependency and peer only; the Strapi app supplies its own copy). The vulnerable code is not used: exploiting it needs `redirect()` (or `redirectDocument()`) in a route `loader` or `action` with an attacker-controlled destination. This plugin's admin code imports neither, and the Strapi admin creates its data router (`createBrowserRouter`) with `lazy` routes only, with no `loader` or `action` and no `redirect()` call.
* Known, not fixable here: the `npm` CLI bundled in `@semantic-release/npm` (release tooling, CI only) ships its own `glob` 13.0.6. Bundled packages cannot be overridden, and every npm release up to 12.2.3 bundles glob ^13.0.6. `npm audit` keeps reporting this moderate finding until npm bundles glob 14.0.6 or newer.
* Known, not fixable here: the `npm` CLI bundled in `@semantic-release/npm` (release tooling, CI only) also ships its own `minimatch` 10.2.5. Bundled packages cannot be overridden; it stays until npm bundles minimatch 11.0.8 or newer.

## [1.3.1](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.3.0...messagegate-v1.3.1) (2026-11-25)


### Bug Fixes

* **admin:** clearer click paths, consistent wording and spacing ([#25](https://github.com/Schero94/Magic-MessageGate/issues/25)) ([a12b449](https://github.com/Schero94/Magic-MessageGate/commit/a12b449dadcf5a04ec3600371a7c8dea714b7c96))


### Fixed

* Templates: the edit and delete row actions are both icon buttons with the template name in their label, and both work with Enter and Space (a Design System table cell with two buttons swallowed those keys).
* The section tab strip starts at the same left edge as the page title on phones and tablets (it used the desktop gutter at every width), and it scrolls below 1080 px instead of 768 px: from 768 to 1079 px the last tab ran past the viewport.

### Changed

* Settings: "Discard changes" next to Save, with a confirmation, returns the form to the stored settings. Before, the only way back was leaving the page.
* Settings cards are sorted so data settings come before integrations: Routing, Consent, Number lookup, Inbox and files, Data retention, then both webhook cards together ("Provider webhooks", renamed from "Webhooks" so it is not confused with "Outgoing webhook").
* The settings subtitle says "number lookup", like the section.

### Changed (provider contracts)

- **Telegram contract snapshot updated to Bot API 10.5** (2026-11-22), regenerated with `npm run contract:specs`. Two 10.5 changes touch what MessageGate calls, and neither needs a code change:
  - `getMe` returns the new `BotFullInfo` instead of `User`, and the getMe-only fields were removed from `User`. Test connection reads only `username`, which `BotFullInfo` still has. The snapshot now includes `BotFullInfo`, and a contract test checks the `getMe` request and the response.
  - A bot can choose (`setMySettings`, `callback_query_mode`) to get `inline_message_id` instead of `message` for buttons in its own messages. The webhook already takes the chat from `from.id` when `message` is missing, so the press is still recorded for the contact and answered, without a link to the outbound message. A contract test covers this update shape.
- `npm run contract:specs` formats the snapshots with the repository's Prettier config before it compares or writes them. Before, `-- --check` reported every snapshot as changed because the committed files are Prettier-formatted.

# [1.3.0](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.2.0...messagegate-v1.3.0) (2026-11-25)


### Features

* register the seven.io webhook on Test connection and hold messages Meta paces ([#21](https://github.com/Schero94/Magic-MessageGate/issues/21)) ([6f32d3a](https://github.com/Schero94/Magic-MessageGate/commit/6f32d3ac673ce73df46e2af8fe6f81c8816d4d73))


### Added

- WhatsApp: a message that Meta accepts but holds for template pacing is no longer reported as sent ([#18](https://github.com/Schero94/Magic-MessageGate/issues/18)). Meta's send answer can carry `message_status` `held_for_quality_assessment` or `paused` (official OpenAPI `MessageStatus`); such a message now gets the new status **`held`** with the reason code `META_HELD_FOR_QUALITY_ASSESSMENT` or `META_PAUSED`, a `held` timeline event, a `messagegate.message.held` event (also sent to the outgoing webhook as `message.status`) and no admin actions. Meta's status webhook decides: `sent`, `delivered` or `read` release it (timeline event `released`, the hold code is cleared); `failed` with 132015 (template paused) fails it and runs the fallback chain. The message log shows "Held by Meta" with an explanation and the next step in all five admin languages, the status filter offers it, analytics count it as waiting, not as sent, and the sandbox number `+4915550000009` ends held. **Not live-verified yet:** Meta holds messages only for paced templates, which cannot be triggered on demand; the mapping is proven by contract tests against the pinned v23.0 OpenAPI enum and Meta's template-pacing page, not by a live run.

- seven.io: **Test connection** registers the account's webhook at seven.io through the official hooks API ([#17](https://github.com/Schero94/Magic-MessageGate/issues/17)): one hook for status reports (`dlr`) and one for inbound SMS (`sms_mo`), request method JSON, pointing at the account's webhook URL. Existing hooks are listed first, so testing again never creates duplicates; a JSON hook for the same URL that the owner made by hand is reused and left alone, and a form or GET hook for that URL is reported on the account card (MessageGate cannot read those). Registration needs a public https `server.url`; otherwise the card says why nothing was registered. The account card shows the result in all five admin languages, and **Remove webhook** (also run when the account is deleted) deletes only the hooks MessageGate created. Nothing secret reaches the browser or the log: the card gets a status, a reason code and counts, never hook ids, the API key or the signing key. seven.io has no per-hook secret; webhooks stay signed with the account's signing key. **Not live-verified yet:** the request and answer shapes follow seven.io's reference page and official OpenAPI (contract tests), and `tests/live/seven.live.test.js` has a new opt-in case for it, but it has not been run against the real seven.io API; no live credentials were available.

# [1.2.0](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.1.3...messagegate-v1.2.0) (2026-11-20)


### Features

* **admin:** explain every provider error code MessageGate classifies ([#16](https://github.com/Schero94/Magic-MessageGate/issues/16)) ([ee3933c](https://github.com/Schero94/Magic-MessageGate/commit/ee3933c9b507ea4009b173f9ca1805cde6929771))

## [1.1.3](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.1.2...messagegate-v1.1.3) (2026-11-20)


### Bug Fixes

* correct provider edge cases found in the API audit ([#13](https://github.com/Schero94/Magic-MessageGate/issues/13)) ([8cc8097](https://github.com/Schero94/Magic-MessageGate/commit/8cc809726bca902a72495712af059f1aca14e9e7))


### Added

- Plain-language explanations, in all five admin languages, for 42 more provider error codes shown in message details and account health: Meta (allowed-list, registration, policy, payment, permission, rate-limit, template quality and parameter errors), Twilio (throttling, sender, geo permissions, unreachable and non-mobile numbers, blocked, A2P 10DLC), seven.io (every documented return code and delivery report) and Telegram (refused message, rejected token). Texts follow the providers' official error references.

### Fixed

- seven.io: the admin and README now say to set the webhook's request method to **JSON**. seven.io's default sends form fields, which MessageGate cannot read; such a signed webhook now logs a warning instead of being dropped without a trace.
- seven.io: SMS texts are cut at 1520 characters (the documented limit) instead of 1600, so texts between 1521 and 1600 characters no longer fail with code 401.
- seven.io: return code 101 for the single recipient is a rejection with the recipient's own error code instead of `uncertain`; 500 (no credit) and 501 (spending limit) mark the account unhealthy; 407004 (recipient unsubscribed) revokes SMS consent.
- seven.io: inbound SMS keep their real receive time (`time` is a Unix timestamp); HLR checks return `roaming` from the documented object.
- Twilio: error 21610 (recipient replied STOP) and an inbound `OptOutType=STOP` (Advanced Opt-Out) revoke consent for the channel, so later sends stop at the consent check instead of failing at Twilio. Error 21611 (sender queue full) is retried.
- Telegram: long texts with `&`, `<` or `>` are no longer cut inside an HTML entity (the Bot API refused them); the 4096 limit counts visible characters.
- Webhook URLs, Twilio status callbacks, signed file links and the webhook raw-body capture follow `api.rest.prefix`. With a custom prefix every webhook used to fail the signature check.
- Outgoing texts are never cut inside an emoji.
- `Retry-After` given as an HTTP date is honoured (capped at 24 hours).
- WhatsApp template messages send `language.policy: "deterministic"`, which Meta's official OpenAPI requires.

### Documentation

- `docs/audits/2026-11-20-provider-apis.md`: audit of all four provider APIs against their official specs and docs.
- `docs/contract-tests.md` and `docs/live-tests.md`: what the contract and live suites prove, the pinned sources, the defects found in the official specs, and the credential keys per provider.

### Tests

- Contract tests (`tests/contract-*.test.js`, part of `npm test`, offline): every adapter request validated against the provider's pinned official spec (Meta `facebook/openapi`, Twilio `twilio-oai`, seven.io `api-schemes`, Telegram Bot API tables), the specs' examples fed back through adapters and webhook handlers, and Twilio's own signature test vector. `npm run contract:specs` rebuilds the pinned specs; `-- --check` reports upstream changes.
- Opt-in live suites (`npm run test:live`, never in CI): Telegram, Twilio (test credentials and magic numbers), Meta (test number) and seven.io, with credentials only from `~/.config/magic-messagegate-live/.env` (mode 600); paid sends, webhook changes and interactive steps each need their own switch, and webhook end-to-end runs use a cloudflared tunnel and restore what they change.

## [1.1.2](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.1.1...messagegate-v1.1.2) (2026-11-18)


### Bug Fixes

* **admin:** opt the dialogs out of the Radix description warning and add a StrictMode harness ([#9](https://github.com/Schero94/Magic-MessageGate/issues/9)) ([a6e300d](https://github.com/Schero94/Magic-MessageGate/commit/a6e300d2effcc1b0f4d0a3dd6893bb5720e2d9da))


### Fixed

- The message details, send message, contact details, number check and account dialogs no longer log the Radix "Missing `Description`" warning: they state that their title is the only label (`aria-describedby={undefined}`).

### Tests

- `npm run test:admin`: StrictMode tests for every admin entry point (no duplicate requests, no leaked timers, listeners, connections or observers after unmount, no console errors or warnings), also run against React 19 in an informational CI job.

## [1.1.1](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.1.0...messagegate-v1.1.1) (2026-11-17)


### Bug Fixes

* **readme:** make images and links work on the Strapi marketplace ([#5](https://github.com/Schero94/Magic-MessageGate/issues/5)) ([d2e2125](https://github.com/Schero94/Magic-MessageGate/commit/d2e2125f2fd9ca9f20ada678d33aebe8ff385911))

# [1.1.0](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.0.1...messagegate-v1.1.0) (2026-11-11)


### Features

* RCS, attachments, number checks and test APIs (1.1.0) ([#3](https://github.com/Schero94/Magic-MessageGate/issues/3)) ([a1c43cf](https://github.com/Schero94/Magic-MessageGate/commit/a1c43cf9059b4d09c159c910ff2e73da18289818))


### Features

- **RCS through Twilio**: new channel `rcs` (account with the Messaging Service SID of the RCS sender), plain-text templates and rich cards with title, image and buttons as Twilio Content templates ("Create on Twilio"), delivered/read/undelivered status callbacks, SMS fallback inside MessageGate's chain. Capability is learned from error 63036 (Twilio has no RCS lookup).
- **Attachments** in `send()`: `attachment: { fileId }` (media library) or `{ url, mimeType }` (public https). WhatsApp media messages and template header media, RCS media, Telegram `sendPhoto`/`sendDocument`; SMS gets a signed, expiring download link. MIME allow-list, magic-byte check, SSRF-safe URL policy, per-channel size caps; only a reference is stored.
- **Media templates**: IMAGE/DOCUMENT/VIDEO headers upload their sample with Meta's Resumable Upload API (`example.header_handle`) and send the header media at send time (attachment or the template's default file).
- **Number checks**: seven.io HLR lookup (active/inactive, network, ported) cached in the database and sharing the monthly budget; optional `blockInactiveNumbers` (`NUMBER_INACTIVE`, no provider cost); `lookup.capabilities(phone)` and `POST /capabilities`.
- **Inbound messages** for WhatsApp, RCS, Telegram and SMS: text, buttons (quick replies, reply buttons, inline keyboards, RCS suggested replies), media, locations; stored sealed, `messagegate.message.received` exactly once across processes, reply context, `inbound.get/list/markProcessed`, `messages.reply`, `conversations.history`, admin Inbox with unread counter, retention and GDPR export/erasure.
- **Inbound media**: download worker (lease per job, retries until the provider window ends), size cap while streaming, type allow-list, magic bytes, EXIF removal for JPEG/PNG, optional scan hook (`inbound.onMediaScan`), storage in the media library (`inboundMedia.storage`), `inbound.getMedia` (buffer, stream, base64), short-lived signed media URLs, `messagegate.media.ready` / `.failed`.
- **Outgoing webhook** (optional): selected events to an https URL with an HMAC-SHA256 signature, retries and an SSRF-safe URL policy.
- **Test APIs**: `send(input, { dryRun: true })` / `messages.preview`, `templates.render`, Content API `POST /templates/render` and `dryRun` on `POST /messages`, sandbox provider mode (`providers.mode: 'sandbox'`) with magic test numbers, `sandbox.simulateInbound`, and the `strapi-plugin-magic-messagegate/testing` export.
- Reply buttons on free-text messages (`buttons`), WhatsApp quick-reply payloads in templates, Telegram inline buttons in templates.

### Migration

- No action needed for existing data: on start, MessageGate adds the new tables (`mg_inbound`, `mg_number_checks`, `mg_attachment_links`, `mg_webhook_out`) and contact columns. Start one replica first when you deploy, then scale up.
- Settings saved by 1.0 keep their channel chain (`whatsapp → sms`). Add `rcs` in Settings → Routing to use it; new installs default to `whatsapp → rcs → sms`. New settings get their defaults.
- Run **Test** once on existing Telegram accounts so the webhook also receives button presses (`callback_query`).
- New RBAC actions **Inbox: read** and **Inbox: manage**; give them to the roles that should see replies. The new Content API routes for inbound messages are separate token permissions (`inbound-api`).
- Inbound text and files are personal data: review the inbox retention (90 days) and your privacy notice. E-mail stays opt-in and off by default; MessageGate never sends e-mail itself.

## [1.0.1](https://github.com/Schero94/Magic-MessageGate/compare/messagegate-v1.0.0...messagegate-v1.0.1) (2026-11-11)


### Bug Fixes

* **release:** publish the package with public access ([#2](https://github.com/Schero94/Magic-MessageGate/issues/2)) ([1295a68](https://github.com/Schero94/Magic-MessageGate/commit/1295a682ff2aef42776faf2765a9534dcf302031))

# 1.0.0 (2026-11-11)


### Bug Fixes

* align CI installs with lockfile settings ([4ed4c72](https://github.com/Schero94/Magic-MessageGate/commit/4ed4c72e6b498f426b0f31420de8e0832954f60a))
* build before verifying WhatsApp package exports ([bbdf206](https://github.com/Schero94/Magic-MessageGate/commit/bbdf2068aba4c83c2943e4f9ecf02ada0b32c778))
* bundle WhatsApp service for Strapi runtime ([f7306ab](https://github.com/Schero94/Magic-MessageGate/commit/f7306ab58e1abf0cbed8779149fbc701fe3e7ce5))


### Features

* add secure isolated WhatsApp plugin ([1cb39b7](https://github.com/Schero94/Magic-MessageGate/commit/1cb39b7e73c869be5cfcd310b9442d6431d4415b))
* establish isolated WhatsApp service ownership ([b6024af](https://github.com/Schero94/Magic-MessageGate/commit/b6024af40a356e8a91dd118793a9e15ba68cad88))
* scaffold local WhatsApp plugin with disabled routes ([19bbbba](https://github.com/Schero94/Magic-MessageGate/commit/19bbbbad035ae03234ae9ec62f0d9e87e8d01ac0))


### Breaking changes

- The package is now `strapi-plugin-magic-messagegate` (plugin id `magic-messagegate`). The former unofficial WhatsApp Web transport (`baileys`, QR pairing, `magic-whatsapp` routes and permissions) has been removed. Earlier `magic-whatsapp` versions were never published to npm.

### Features

- WhatsApp Cloud API, Telegram Bot API and SMS (seven.io, Twilio) through small fetch adapters, no vendor SDKs.
- Durable outbox with exactly-once dispatch across processes (PostgreSQL `FOR UPDATE SKIP LOCKED`, MySQL, SQLite), lease fencing, 1/5/15 minute backoff, `notAfter` deadlines and an `uncertain` state that is never resent automatically.
- Templates with zod-validated variables, WhatsApp template submission and status sync, SMS segment counting.
- Delivery and read tracking through signed webhooks (Meta, Telegram, seven.io, Twilio) with dedupe and replay protection.
- Consent per channel, STOP keywords, suppressions, learned WhatsApp reachability (error 131026), fallback chain WhatsApp → SMS → e-mail (Magic Mail).
- Number pre-check (E.164, line type) with an optional cached Twilio Lookup and a monthly budget.
- Admin and content API routes with RBAC actions, zod validation and rate limits; GDPR export and erasure; retention jobs.

### Security

- The Content API accepts Strapi API tokens only (`content-api-token` in Strapi 5.61, `api-token` before). Users-permissions logins get `403 FORBIDDEN` unless `contentApi.allowUsersPermissions` is set, because these routes act on any phone number.
- The paid number lookup in the admin needs the `contacts.manage` permission; the free format check stays available with `contacts.read`.
- A send accepts at most 50 variables and 20 metadata keys.

### Documentation

- New README, `AGENTS.md` API contract, GitHub Pages site with `llms.txt` and `llms-full.txt` (`npm run docs:llms` keeps the latter in sync), and an 8-process PostgreSQL acceptance record.

### Migration

- Remove `magic-whatsapp` from `config/plugins.*` and add `magic-messagegate`. Set `MESSAGEGATE_ENCRYPTION_KEY` (32+ random characters); without it the plugin derives keys from `APP_KEYS`.
- Old `magic-whatsapp` permissions disappear; grant the new `plugin::magic-messagegate.*` actions to admin roles.

## Release tags and npm versions

- Release tags use `messagegate-v${version}` (`.releaserc.json` `tagFormat`). Every version on npm has one: `messagegate-v1.0.1`, `messagegate-v1.1.0`, `messagegate-v1.1.1`, ...
- `messagegate-v1.0.0` exists as a tag but 1.0.0 was never published: the first release run failed at the npm step (OIDC token exchange `404 package not found`), after `@semantic-release/git` had pushed the tag. 1.0.1 (#2) is the first version on npm and carries the same code plus public access.
- `v1.0.0` and `v1.0.1` (2026-10-13) are the tags of the private predecessor `strapi-plugin-magic-whatsapp` from this repository's history. They were never published to npm and are not MessageGate versions. They stay in place because they are published GitHub releases.
- `0.0.0-stage` on npm (2026-11-11 08:35, description "Temporary package placeholder for staged publishing", 2 files, no code) is the placeholder npm created when the 1.0.1 run staged the first publish of the new package; 1.0.1 itself went live on approval at 08:37. It has no tag, is not a release and must not be installed; the package owner deprecates it with `npm deprecate strapi-plugin-magic-messagegate@0.0.0-stage "Placeholder created by npm staged publishing. Not a release; install strapi-plugin-magic-messagegate@latest."`.
