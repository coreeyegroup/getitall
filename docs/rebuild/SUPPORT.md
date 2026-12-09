# WhatsApp and Telegram customer support (0.29.0, console setup 0.30.0)

Decisions DEC-41 and DEC-42, work items MW-23 and MW-24, threats T35 to T37. Architecture and benchmark: the Claude Doc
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

## Owner setup (0.30.0: all in the console)

Open **Support channels** in the console menu (needs `support:channels:manage`: Owner and Platform administrator).
Keys typed there are stored encrypted with `GETITALL_SECRET_KEY` and shown only as their last four characters.
Keys in `platform.env` (section 5 of SERVER_SETUP) still work as a fallback for a messenger with no connection here.

### Telegram (about 5 minutes)

1. In Telegram, message **@BotFather**, send `/newbot`, choose a name and a username ending in `bot`, copy the token.
2. Console → **Support channels** → Telegram: paste the **Bot token**, press **Connect Telegram** (the token is
   checked with Telegram and the bot's username filled in; a webhook secret is made for you).
3. Press **Connect webhook** (open the console on its `https://` address first), then **Test connection**.
4. Press **Switch on**.

### WhatsApp (Meta Cloud API; Meta's verification can take days)

1. **Meta Business Manager** (business.facebook.com): complete Business Verification.
2. **developers.facebook.com → Create app → Business**, add the **WhatsApp** product, link the business.
3. **WhatsApp → API Setup**: add the support number (not in use on the WhatsApp app), verify it, set the display
   name. Note the **Phone number ID** and the **WhatsApp Business Account ID**.
4. **Business settings → Users → System users**: add an admin system user, assign the app and the WhatsApp account,
   **Generate token** with `whatsapp_business_messaging` and `whatsapp_business_management`, never expiring.
5. **App settings → Basic**: note the **App ID** and the **App secret**.
6. Console → **Support channels** → WhatsApp: paste the access token, app secret, phone number ID, app ID and business
   account ID; press **Connect WhatsApp** (checked with Meta). A verify token is made for you and shown.
7. Press **Connect webhook**: the console registers its own address with your Meta app (field `messages`) and
   subscribes your business account to the app. Without the app ID, paste the shown webhook address and verify
   token into **WhatsApp → Configuration → Webhook** yourself and subscribe to **messages**.
8. **WhatsApp Manager → Payment settings**: add a payment method.
9. **Message templates**: create a utility template with no variables (for example `support_followup`); after
   approval set **Settings → Customer support → WhatsApp follow-up template** to its name.
10. Press **Switch on**.

### Approvals when you are the only administrator

Risky settings and role grants still create an approval request. While nobody else holds the permissions to decide
it, the person who asked sees **Approve** and **Reject** on the request in **Approvals** with a required reason; the
decision is recorded as made alone (`approvals.request.decided_alone`). As soon as a second administrator exists,
requests go back to needing them. The same holds for verifying a partner's file.

### Support team

Give people the roles **Support agent** (read, reply), **Support lead** (also assign and manage) or **Grievance
officer** in **People and access**, scoped to the places they serve. Chats with no known place are seen only by
people whose role covers the whole country.

### AI answers (optional)

Add `AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY=...` to `platform.env`, restart, then switch on
`support.ai_enabled` in Settings (a second person, or you alone while you are the only administrator). `support.ai_model` and `support.ai_max_turns` limit cost. Without it the bot
uses the menu and hands over when it does not understand.

## Checks after switching on

- Send `hi` to the bot: the menu comes back within a few seconds.
- Console **Support inbox** shows each channel as "on".
- Send `agent`: the chat appears in the Customers queue with a reply-due time.
- `journalctl -u getitall-api -n 100 | grep -i conversations` shows no signature refusals.
