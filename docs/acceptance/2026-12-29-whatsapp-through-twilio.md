# WhatsApp through Twilio beside Meta (2026-12-29)

Build under test: the plugin build of branch `feat/whatsapp-twilio`, copied into an isolated host.

## Host

- Strapi 5.68.0, Design System 2.7.0, SQLite, loopback port, `admin.autoOpen: false`.
- Accounts in sandbox mode, so no provider was contacted.
- Synthetic fixtures: connected accounts for WhatsApp (Meta), RCS (Twilio), Telegram and SMS (seven.io), contacts `+49 1555 0100 xxx`.

## Automated checks

435 unit and contract tests, 20 admin tests and 14 PostgreSQL tests pass. The requests to Twilio and its webhooks are checked against Twilio's published OpenAPI files (see [contract tests](../contract-tests.md)).

## Browser

Playwright, Chromium headless.

| Check         | Result                                                                                                                                                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connect       | the login of the connected RCS account is preselected, only the number is asked for; without a number the focus moves into that field; the connection test shows the sender and its webhook; the Meta account stays in charge of the channel |
| Template      | a template approved at Meta is submitted to Twilio with the account preselected, then the editor shows both states                                                                                                                           |
| Layout matrix | all screens, plus choosing a channel, the Twilio form, the submit dialog and the editor with two states, at 1440, 1080, 1024, 768, 520, 390 and 320 px, light and dark: no horizontal overflow, no console error, no failed request          |

## Sending over HTTP

| Case                                                 | Result                                           |
| ---------------------------------------------------- | ------------------------------------------------ |
| no account named, approved at both                   | sent through Meta                                |
| Twilio account named                                 | sent through Twilio                              |
| Twilio account named, template only approved at Meta | refused before sending (`TEMPLATE_NOT_APPROVED`) |
| Meta account deactivated                             | sent through Twilio                              |
| contact without consent                              | refused (`NO_CONSENT`)                           |

## Update and rollback

Databases of 1.6.0 and of the version before this branch, with saved and with never-saved settings, on SQLite and PostgreSQL: two processes update at the same time, a message queued before the update is delivered after it, approvals at Meta stay, the older version still starts and sends through Meta on the updated database, and the new version starts again after that.

The older versions do not know WhatsApp through Twilio. If such an account is active after a rollback and no Meta account can send, they send its messages as SMS. The changelog tells admins to deactivate the account before going back.

## Review before the merge

An independent review with its own reproductions found 13 faults, and writing the regression tests showed two more. All are fixed. The tests are in `tests/whatsapp-twilio-accounts.test.js` and `tests/whatsapp-twilio-admin.test.js`.

| Fault                                                                                                 | Now                                                                                   |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| text next to a PDF or video got lost, because Twilio drops it                                         | goes through Meta or the next channel, or is refused; a file can be sent without text |
| a text over 1,600 characters was accepted and failed later; one channel's limit ended the whole chain | checked before it is stored; the next channel is tried                                |
| messages from people with a hidden number were dropped                                                | the prefix Twilio puts before the user ID is removed                                  |
| a second Twilio account could change statuses and quotes of the first one                             | the signing account has to be the one that sent                                       |
| its report kept the real report from being processed                                                  | reports are counted per account                                                       |
| a reply to a number that is not connected left through another number                                 | such messages are ignored with a warning                                              |
| a typed answer matched an older question or one from another number                                   | only the newest message of that number, or the quoted one                             |
| a template stopped in one Twilio account was stopped for all                                          | per account                                                                           |
| an approval stayed when the text was changed at the same moment or by an older version                | the approval stores which text it is for                                              |
| a template deleted at Twilio did not fall back to Meta                                                | the next account sends, and the copy waits for a new approval                         |
| the connection test called a dead webhook address its own                                             | it is replaced                                                                        |
| only one of several Meta accounts could be chosen for a submission                                    | all are listed                                                                        |
| a database error before sending left the message on "uncertain"                                       | it is tried again                                                                     |
| a database error while storing a report counted as "already known"                                    | the provider sends the report again                                                   |
| Meta's reason for a rejection was replaced by a code                                                  | the reason stays                                                                      |

## Not done

- Live providers. No Twilio credentials were available, so no real phone received a message and no template went through a real review. `tests/live/twilio.live.test.js` contains a paid test for Twilio's WhatsApp sandbox (see [live tests](../live-tests.md)).
- Answers from a list. Twilio does not document the fields it reports for a chosen list entry. MessageGate reads `ListId` and otherwise matches the title against the options it sent.
