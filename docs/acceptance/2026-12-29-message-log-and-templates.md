# Message log, replies and template builder (2026-12-29)

Build under test: the plugin build of branch `feat/tracking-and-templates`, copied into an isolated host.

## Host

- Strapi 5.68.0, Design System 2.7.0, SQLite, loopback port, `admin.autoOpen: false`, admin languages en, de, fr, es and pt.
- Accounts in sandbox mode, so no provider was contacted. The admin's own release check was answered by the browser script.
- Two synthetic admins: a super admin, and a role that may only read messages.
- Synthetic fixtures: WhatsApp, SMS, Telegram and RCS accounts, templates in several versions, contacts `+49 1555 0100 xxx`, messages that were delivered, failed, uncertain or answered, quoted and unquoted replies, a button reply and a photo.

## Results

Playwright, Chromium headless.

| Check            | Result                                                                                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout matrix    | 16 screens at 1440, 1080, 1024, 768, 520, 390 and 320 px, light and dark (224 runs): no horizontal overflow, no cut-off table, no console error, no failed request            |
| Filter bar       | Messages, Inbox and Contacts at 390 and 1440 px, 64 checks: folding and the active count, Enter keeps the focus, reload, back and forward show the number that applies, reset |
| Template journey | ready text, rename a variable, save, send a test, missing consent, open the contact, record consent, send again, message in the log with number, text and status              |
| Versions         | add a language from the current text; a language that exists already is flagged before saving; the key stays fixed; both versions are listed                                  |
| Message log      | reply filter, search by number, details by Enter, Escape closes and the focus returns, back button, CSV export follows the filter                                             |
| Restricted role  | masked numbers, no export, no send button and no conversation link; 403 for the export, inbox, contacts and settings routes                                                   |
| Content API      | `GET /messages` with filters and `GET /messages/:id/replies` with a token; 401 without a token, 403 without the permission, 400 for an unknown filter value                   |
| German           | messages, templates, starter texts, settings and analytics show none of the English labels                                                                                    |

Found and fixed during the run:

1. Saving a new template asked whether to leave the page.
2. A variable was inserted at the start of the text when the field had never been focused.
3. The one-time code of an SMS template with a variable named `code` was kept in the log. Such templates are now recognised by their key and variable names.
4. Contacts and Analytics were cut off on phones.
5. A phone number in a filter lost its `+` in the field after a reload. The results were right.

Not done in this run: `measure.js` (contrast, spacing and target sizes) and live providers.
