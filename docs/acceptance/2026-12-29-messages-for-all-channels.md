# Messages for all channels and the channel cascade (2026-12-29)

Build under test: the plugin build of branch `feat/cross-channel-templates`, copied into an isolated host.

## Host

- Strapi 5.68.0, Design System 2.7.0, SQLite, loopback port, `admin.autoOpen: false`, admin languages en, de, fr, es and pt.
- Accounts in sandbox mode, so no provider was contacted.
- Synthetic fixtures: two messages for all channels (buttons with links and a phone number, a poll), contacts `+49 1555 0100 xxx` that answered with a tap on RCS, a vote on Telegram and the number 2 by SMS, a message that failed on RCS and went out on WhatsApp, and one that waits for its delivery report.

## Load

200 contacts get one message at the same moment, a quarter of them ends on each channel (450 provider requests), then all 200 answer at once. Every webhook is delivered twice, to different processes, and delivery reports also arrive before the answer to the send request. The providers are local fakes with 100 ms response time; the processes are separate Node.js processes on one database. Checked: every contact reached, no provider request twice, one successor per failed message, every answer once, at the right message and number (`tests/load.test.js`, `tests/pg/load-pg.test.js`).

| Database   | Processes | Worker interval | All 200 reached | All 200 answers stored |
| ---------- | --------- | --------------- | --------------- | ---------------------- |
| SQLite     | 1         | 5 s (default)   | 17.3 s          | 0.69 s                 |
| SQLite     | 4         | 5 s (default)   | 13.0 s          | 0.81 s                 |
| PostgreSQL | 1         | 5 s (default)   | 13.9 s          | 0.40 s                 |
| PostgreSQL | 4         | 5 s (default)   | 9.5 s           | 0.48 s                 |
| SQLite     | 1         | 250 ms          | 12.8 s          | 0.75 s                 |
| SQLite     | 4         | 250 ms          | 7.2 to 8.4 s    | 0.7 s                  |
| PostgreSQL | 1         | 250 ms          | 8.9 to 9.2 s    | 0.38 to 0.41 s         |
| PostgreSQL | 4         | 250 ms          | 4.8 to 5.3 s    | 0.26 to 0.28 s         |

The same test on a computer slowed down on purpose (SQLite, background priority): 35 seconds with one process, 37 to 40 seconds with four.

The slow runs showed one case that no code can solve: if a provider closes an idle connection at the moment a stalled process uses it, nobody knows whether the request arrived. Such a message ends as _uncertain_ (`ECONNRESET`), is not sent again and does not move to the next channel, so an admin has to decide. The fake providers of the load test therefore keep their connections open.

To see whether the tests notice mistakes, three were built in on purpose. A claim without its condition and a wrong mapping of answers fail the load test. A missing check for an existing successor passes the load test but fails two tests in `tests/cascade.test.js`.

## Browser

Playwright, Chromium headless.

| Check         | Result                                                                                                                                                                                                                                                                |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout matrix | builder (new, buttons, poll, from an existing template, from one channel), chat answers, message details, templates, settings and accounts at 1440, 1080, 1024, 768, 520, 390 and 320 px, light and dark: no horizontal overflow, no console error, no failed request |
| Click path    | from a ready text to a saved template in three clicks; errors at the field and nothing sent while one is open; saved state stays; extending an existing template to all channels; replacing an independent version after a question                                   |
| Settings      | SMS cannot be moved before another channel, the time limit saves, an old order with SMS earlier can be fixed with one button                                                                                                                                          |
| Keyboard      | the focus moves into a new title or answer and stays on the page after one is removed, arrow keys switch the preview, the space key selects channels                                                                                                                  |
| Languages     | builder, picker and settings in en, de, fr, es and pt without missing texts                                                                                                                                                                                           |

## Update and rollback

Databases of 1.6.0 with saved and with never-saved settings, on SQLite and PostgreSQL: two processes update at the same time, a message queued before the update is delivered after it, a saved channel order stays, 1.6.0 still starts and sends on the updated database, and the new version starts again after that.

## Review before the merge

A second pass over the finished branch found four mistakes, each now covered by a test:

- A value used only in the SMS text was not asked for when sending, so the chain ended without an SMS. All channels now ask for all values, and a channel that cannot show the message later is passed over.
- Changing only the instruction for numbered answers reset the approval at Meta and the card at Twilio.
- Replacing a one-time code template of Meta left a half-saved message.
- **Retry** on a failed message did not ask although another channel had taken over (also in 1.6.0).

The layout matrix ran again after the changes (392 screens, no problem), together with the click path, the update of a 1.6.0 database and the load test on SQLite and PostgreSQL.

## Set up from code

Strapi 5.68.0, SQLite, sandbox mode, a new database, and an app that describes two Twilio accounts, two settings and a template in `bootstrap`:

- The first start created everything, tested both accounts and submitted the template. The second start changed nothing and called no provider. The results contain no secret.
- Content API: no token and a token that only sends got `403`; a token with the template permissions listed, created (`201`), repeated (`200`, `unchanged`) and submitted templates, and could not send. A mistake in the input answered `400` with the field.
- PostgreSQL: six processes that start at the same moment create each account and template once and register the webhook once (`tests/pg/as-code-pg.test.js`).

An independent review of this part found eleven points, each now fixed and covered in `tests/as-code.test.js`:

- A save that was interrupted could leave the channels with different texts, and no later start repaired it. A message and its channel templates are now saved in one transaction.
- Optional lists of a routing rule, spaces in a keyword, unset limits or another spelling of a bot's name counted as a change at every start.
- An account stayed without its webhook when Telegram refused it once, when the public address was set later, or when the process ended between saving a token and testing it.
- One stored value that this version doesn't know reset all settings.
- Code could not switch a Twilio sender or remove an optional value, and nothing reported two default accounts on one channel.
- `PUT /templates/…` with `submit` didn't ask for the permission to submit.
- Submitting an approved template again at Twilio started a new review.
- A lease renewal that was still running could take the lease again after its release.
- A channel an admin had switched off came back with the next change in the code.
- A typo in `submit` or `replace` was ignored, and errors in settings named no `field`.
- While writing the tests: a change of one account field reset active state, default, priority and limits (also in 1.6.0).

## Not done

- Live providers. Requests and webhooks are checked against the published specifications (see [contract tests](../contract-tests.md)), but no real phone received these messages.
- WhatsApp's own time limit for a message (`message_send_ttl_seconds`) is not set. After the time limit in MessageGate, WhatsApp can therefore still deliver the first message later.
