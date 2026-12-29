# Screenshots

Taken with Playwright on isolated Strapi hosts (SQLite, local fake or sandbox providers) with synthetic data only: numbers `+49 1555 0100 xxx`, a generated parcel photo, the shop `shop.example.test` and generated credentials. No real account, contact or provider was involved.

- Strapi 5.68 (version 1.8): choosing a channel and connecting WhatsApp through Twilio.
- Strapi 5.68 (version 1.7): the template list, the ready texts, the editor for all channels and the settings.
- Strapi 5.68 (version 1.6, screens unchanged since): inbox, conversations, contacts and contact details.
- Strapi 5.68 (version 1.5, screens unchanged since): messages, message details and replies, the RCS editor, analytics and the send dialog.
- Strapi 5.61 (version 1.1, screens unchanged since): accounts, connecting WhatsApp through Meta, the number check and the homepage widget.

Each screen exists as `<name>.png` (1440 px, light), `<name>-dark.png` (1440 px, dark) and `<name>-mobile.png` (390 px, light). Regenerate them after UI changes so README and GitHub Pages match the shipped build.
