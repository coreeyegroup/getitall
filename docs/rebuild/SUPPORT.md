# WhatsApp and Telegram customer support (0.29.0)

Decision DEC-41, work item MW-23, threats T35 and T36. Architecture and benchmark: the Claude Doc
"GETITALL · WhatsApp and Telegram support architecture" (9 Dec 2026).

## What exists now

| Part | State |
|---|---|
| WhatsApp Cloud API adapter (Meta direct, Graph `v26.0`) | Built: signed webhook, verify handshake, text, buttons (up to 3) and lists, templates, delivery and read receipts, BSUID senders without a phone |
| Telegram Bot API adapter | Built: secret-token webhook, private chats only, inline buttons, "share my number" button, `/start link-XXXXXX` deep link |
| Durable job queue (`jobs.queue`) | Built: webhooks stored once per event id, answered at once, handled by the queue with retry and backoff; runs in the API process |
| Contacts and trust | Built: unlinked, linked by the sender's own phone (masked facts), verified by a one-time code from the account page (full facts) |
| Bot menu | Built: track an order, returns and refunds, talk to a person, connect my account; order numbers typed directly; STOP and START |
| Handoff and inbox | Built: queues Customers, Partners, Grievances; desk hours and first-response clock; grievance 48-hour acknowledgement clock; console page **Support inbox**: take, reply, notes, hand back, resolve, unassign |
| WhatsApp 24-hour window | Built: free text only inside it; after it only the follow-up template (setting) |
| AI answers (Claude) | Built, off by default: tools limited to the customer's own orders and returns; personal data masked; refusal or failure hands over |
| Consent and retention | Built: append-only consent log; transcripts redacted after `support.transcript_retention_days` |
| Order-event notifications (shipped, delivered) on WhatsApp | Not built: needs approved utility templates; next step |
| Seller replies from the partner workspace | Not built; partner questions go to the Partners queue |
| Instagram, web chat, a BSP (Gupshup, Interakt) | Not built; the adapter contract allows them |

## Owner setup

Everything stays off until the keys are on the server **and** a second person switches the channel on in Settings.

### Telegram (about 10 minutes)

1. In Telegram, open **@BotFather**, send `/newbot`, choose a name and a username ending in `bot`. Copy the token.
2. Optional: `/setdescription`, `/setuserpic`, `/setcommands` with `start - Main menu`.
3. On the server: `openssl rand -hex 32` makes the webhook secret.
4. Add to `/etc/getitall-platform/platform.env`:
   ```
   TELEGRAM_BOT_TOKEN=<token from BotFather>
   TELEGRAM_WEBHOOK_SECRET=<the hex secret>
   TELEGRAM_BOT_USERNAME=<username without @>
   ```
5. `sudo systemctl restart getitall-api getitall-worker`
6. Point Telegram at the server (reads the values from the file, so nothing is typed on the command line):
   ```bash
   sudo bash -c 'set -a; . /etc/getitall-platform/platform.env; curl -sS "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
     --data-urlencode "url=https://<console domain>/api/v1/conversations/webhooks/telegram" \
     --data-urlencode "secret_token=${TELEGRAM_WEBHOOK_SECRET}" \
     --data-urlencode "allowed_updates=[\"message\",\"callback_query\"]" --data-urlencode "drop_pending_updates=true"'
   ```
   Expect `{"ok":true,...}`. Check with `getWebhookInfo` the same way.
7. Console, **Settings → Customer support → `support.telegram_enabled`** on; a second person approves.

### WhatsApp (Meta Cloud API, days because of verification)

1. **Meta Business Manager** (business.facebook.com): complete Business Verification with the company documents.
2. **developers.facebook.com → Create app → Business**, add the **WhatsApp** product, link the business.
3. **WhatsApp → API Setup**: add the support phone number (it must not be in use on the WhatsApp app), verify it by
   SMS or call, set the display name (Meta reviews it). Copy the **Phone number ID**.
4. **Business settings → Users → System users**: add an admin system user, assign the app and the WhatsApp account
   with full control, **Generate token** with `whatsapp_business_messaging` and `whatsapp_business_management`, no
   expiry. This is `WHATSAPP_ACCESS_TOKEN`.
5. **App settings → Basic → App secret**: this is `WHATSAPP_APP_SECRET`.
6. Choose a verify token: `openssl rand -hex 24` (`WHATSAPP_VERIFY_TOKEN`).
7. Add the four keys to `platform.env` and restart (as for Telegram).
8. **WhatsApp → Configuration → Webhook**: callback URL
   `https://<console domain>/api/v1/conversations/webhooks/whatsapp`, the verify token from step 6, **Verify and
   save**, then subscribe to the **messages** field.
9. **WhatsApp Manager → Payment settings**: add a payment method (replies inside the 24-hour service window are
   free; templates are charged).
10. **Message templates**: create a utility template with no variables, for example `support_followup`
    ("We have an update on your support request. Reply to this message to continue."). After approval set
    `support.whatsapp_followup_template` to its name and `support.whatsapp_template_language` to its language.
11. Console: `support.whatsapp_enabled` on; a second person approves.

### Support team

Give people the roles **Support agent** (read, reply), **Support lead** (also assign and manage) or **Grievance
officer** in **People and access**, scoped to the places they serve. Chats with no known place are seen only by
people whose role covers the whole country.

### AI answers (optional)

Add `AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY=...` to `platform.env`, restart, then switch on
`support.ai_enabled` (second person). `support.ai_model` and `support.ai_max_turns` limit cost. Without it the bot
uses the menu and hands over when it does not understand.

## Checks after switching on

- Send `hi` to the bot: the menu comes back within a few seconds.
- Console **Support inbox** shows each channel as "on".
- Send `agent`: the chat appears in the Customers queue with a reply-due time.
- `journalctl -u getitall-api -n 100 | grep -i conversations` shows no signature refusals.
