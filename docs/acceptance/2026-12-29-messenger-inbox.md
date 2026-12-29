# Messenger inbox (2026-12-29)

Build under test: the plugin build of branch `feat/messenger-conversations`, copied into an isolated host.

## Host

- Strapi 5.68.0, Design System 2.7.0, SQLite, loopback port, `admin.autoOpen: false`, admin languages en, de, fr, es and pt.
- Accounts in sandbox mode, so no provider was contacted.
- Synthetic fixtures: seven conversations on WhatsApp, SMS and Telegram with contacts `+49 1555 0100 xxx`, over up to three days, with a photo, reply buttons, a quoted reply, messages in every delivery state, a closed WhatsApp window and one conversation of 121 messages.

## Results

Playwright, Chromium headless.

| Check                     | Result                                                                                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Layout matrix             | Inbox, four conversations, contacts, messages and message details at 1440, 1080, 1024, 768, 520, 390 and 320 px, light and dark (112 runs): no horizontal overflow, no console error, no failed request                                          |
| Reading                   | opens at the newest message, marker above the first unread one, the unread badge goes away, the arrow leads back to the end, older messages load while scrolling up and the place is held, all 120 messages appear once and stay after a refresh |
| Writing                   | Enter sends and Shift + Enter starts a new line on computers, Enter starts a new line on phones, the field grows, unsent text survives switching conversations, the focus stays in the field                                                     |
| Working through           | done badge and filter, channel and phone number filters, reset, contact details return the focus, template dialog with the number filled in, "Why?" opens the message in the log                                                                 |
| `measure.js`              | inbox and four conversations at 1440, 1080, 768, 390 and 320 px, light and dark: no finding for contrast (4.5:1), row heights, spacing, cut-off text or target size                                                                              |
| `measure.js`, other pages | messages, templates, editor, analytics, settings and contacts at 1440, 768 and 390 px: contrast without findings; small targets remain in the Design System's back link, page links, tag buttons and field actions                               |
| Database                  | same tests on SQLite and PostgreSQL; with 200,000 sent and 60,000 received messages of 20,000 contacts the list takes about 50 ms on SQLite and 70 to 220 ms on PostgreSQL                                                                       |

Found and fixed during the run:

1. A one-time code was readable in the conversation until it was delivered, because the text came from the send payload.
2. The card around the chat could be scrolled, so the header moved out of view. Hidden texts for screen readers reached beyond the scrolling area.
3. A sent message kept its clock for up to ten seconds. The chat now checks every two seconds while a message is on its way.
4. The "Why?" link was too small to tap.

Not done in this run: live providers.
