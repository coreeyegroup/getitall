# Changelog

One entry per release, newest first. Heading: `## [x.y.z] · YYYY-MM-DD · Agent: <name>`. Each entry is the hand-over
note for the next agent or person: what changed, gap IDs, decision (DEC) and work item (MW), what was not verified,
and what is next. Rules: `AGENTS.md`. Releases 0.1.0–0.8.0 are described in `README.md` and `docs/`.

## [0.33.0] · 2026-12-10 · Agent: Claude
- **Console: bigger text, much less empty space** (DEC-45, MW-27). Owner feedback on 0.32.0 (Support channels page):
  the text was still small and the spacing had grown instead. Benchmarked against Amazon Seller Central's dense forms.
  - Text: body, inputs, buttons and navigation 16 px (was 15); field labels 15 px bold in full ink (were 13.5 px grey);
    hints 13.5 px; table headers 13 px bold in sentence case (were 12.5 px capitals); facts 15 px.
  - Spacing: controls 36 px high (were 38); gaps between fields 10 px (were 16); label to box 4 px (were 6); cards
    14×16 px padding (were 20) with 12 px between them (were 16); table rows 8 px padding (were 11); navigation rows
    32 px (were 36); page title area and section headings tighter; line height 1.4.
  - **Labels beside fields** in plain one-column forms wide enough for it (Support channels, setting changes, most
    dialogs): label right-aligned in a 190 px column, box to the right, hint under the box, buttons lined up under the
    boxes, and the facts above (Status, Bot, Webhook) on the same column. This about halves the height of such forms.
    Forms that put several fields side by side (product editor, price rules) keep labels on top so rows stay even.
    Decided by container queries, so the same form stacks on a phone or in a narrow panel.
  - Cards are flat with a thin border (Seller Central style) instead of a soft shadow.
  - Support channels shows WhatsApp and Telegram one under the other at reading width, so both fit on one screen
    and every hint fits on one line.
  - Fixed: the Check button on Places stretched to half the card; phone tables no longer cut long setting
    descriptions (columns keep a readable width and the table scrolls sideways).
- Verified: lint, types, console build, the full browser test, every console route and opened record in light and
  dark at 1360 px and 390 px with no console errors and no links to missing pages, both release checks. API unchanged.
- Not verified: Safari and Firefox (container queries and `:has()` need Safari 16 / Firefox 121 or later); the live
  server was not opened (no login from here), the same build was checked locally.

## [0.32.0] · 2026-12-10 · Agent: Claude
- **Console: second visual pass and light, dark and system themes** (DEC-44, MW-26). Owner feedback after 0.31.0:
  fonts too small, alignment still off, too much space between lines.
  - **Type scale:** body text 15 px (16 px on phones), labels and hints 13.5 px (were 11–12 px), headings 17/24 px,
    figures on Home 30 px. Line height 1.45 for text and 1.3 inside tables, labels and lists; paragraph and list gaps
    tightened.
  - **Spacing and alignment:** a 4 px spacing grid; every input, select and button is 38 px high (32 px inside tables),
    so filter bars and form rows line up; checkboxes centred on their label; table cells centred vertically; buttons
    in a row of fields sit on the field line; facts lists align on the text baseline. With a record open the list and
    the detail share the width equally; below 1180 px they stack. On phones tables keep each row on one line and scroll
    sideways instead of breaking words, and the brand text no longer squeezes the search box.
  - **Themes:** Light, Dark or System (follows the device) in the account menu and on the login screen; remembered on
    the device; applied before the first paint, so a dark choice never flashes white. Every colour is a token with a
    light and a dark value (status badges, notices, errors, support chat bubbles, dialogs, the QR code stays on white).
    Invoices always print in light colours.
- Verified: lint, types, console build, smoke, the full browser test (now also switches to Dark, reloads, checks it
  stays, and returns to System), every console route and every opened record in light and dark at 1360 px and 390 px
  with no console errors and no links to missing pages, both release checks. API unchanged (unit tests not affected).
- Not verified: Safari and Firefox; contrast measured by eye against the palette, not with a tool. The 0.16 storefront
  on getitall.in is a separate code base and was not changed.

## [0.31.0] · 2026-12-09 · Agent: Claude
- **Console redesign and flow fixes after a page-by-page audit** (DEC-43, MW-25). Every console screen was opened in
  Chromium as the owner, on desktop (1360 px) and phone (390 px), and compared with Shopify admin, Amazon Seller Central
  and Flipkart Seller Hub. No capability was removed; every screen, filter, action and permission check is unchanged.
  - **Navigation in task groups** instead of one list of 29 links: Home; Sell (orders, shop, quotes, support inbox,
    support channels); Catalogue; Pricing; Customers; Partners and stock; Platform (approvals, people, roles, places,
    settings, audit, academy). Groups with nothing the person may open are hidden. The active link is the longest match,
    so Support channels no longer also lights up Support inbox; detail pages (item, checkout, invoice, account) light up
    their parent. Each page shows its group above the title.
  - **Top bar** across the page with the brand, global search and an account menu (My account, Log out) instead of
    loose links. Phone: the menu slides over a dimmed page and closes on navigation; no page is wider than the screen.
  - **Home answers "what needs me now"**: a to-do list with counts that open the filtered screen (approvals, orders to
    accept, chats waiting for a person, partner applications, expiring partner documents, listings waiting for review),
    shortcuts to common tasks, and roles with permissions folded away instead of a wall of permission codes.
  - **Flow fixes:** Orders opens on every order in the staff member's places (it showed only the owner's own purchases);
    `?view=` and `?status=` deep links on Orders, `?status=` on Partners and Support inbox, `?review=true` on Products.
    Invoice opened without a document showed "Loading…" forever; it now points to Orders, with Back to orders next to
    Print. Checkout with an empty cart showed the error twice and a disabled form; it now offers the shop and orders.
    Cart lines have a Remove button; the pincode box is a real form (Enter works, digits only, shows the current one).
    Checkboxes in filter bars no longer stretch to 200 px and float above their label. Settings has jump links to each
    of its groups. Quiet buttons (Reject, Cancel order, Return items, Print) now look like buttons, not plain text.
  - **Visual system** (`globals.css`): 14 px type, quieter surfaces with soft shadows, status badges coloured by
    meaning (green done, amber waiting, blue in progress, red stopped), table headers on a tinted row, selected rows
    marked, focus rings, a login screen on the brand colour. When no record is chosen, lists take most of the width
    and the detail side shrinks to a hint.
- Verified: lint, types, console build, 86 unit tests, smoke, the full browser test (`scripts/browser.mjs`: owner and
  second admin through places, people, approvals, settings, audit, catalogue, pricing, accounts, partners, import,
  assortment, academy, stock, shop, checkout, fulfilment, invoice and returns; updated for the new link names and the
  account menu), every console route opened on desktop and phone with no console errors and no links to missing
  pages, both release checks.
- Not verified: Safari and Firefox (Chromium only); the 0.16 storefront on getitall.in is a separate code base and
  was not changed. Open: several actions still ask through the browser's own prompt boxes (order notes, return
  reasons); replacing them with in-page dialogs is the next step.

## [0.30.0] · 2026-12-09 · Agent: Claude
- **Connect WhatsApp and Telegram from the console; a sole administrator can decide their own requests** (DEC-42,
  MW-24; migration 012; threat T37; `docs/rebuild/SUPPORT.md`).
  - New console page **Support channels** (`support:channels:manage`, Owner and Platform administrator): add, edit,
    switch on or off, test and delete the WhatsApp and Telegram connections. Keys are checked with Telegram or Meta
    before saving, stored encrypted (AES-256-GCM with `GETITALL_SECRET_KEY`) in `conversations.channel_settings`, and
    shown only as their last four characters; leaving a key empty keeps the saved one. Telegram's webhook secret and
    WhatsApp's verify token are made for you.
  - **Connect webhook** button: Telegram `setWebhook` with the secret; WhatsApp registers the console's own https
    address with the Meta app (with the App ID) and subscribes the business account (with its ID). The webhook address
    and verify token are shown for setting it up by hand instead.
  - platform.env keys still work as a fallback; the 0.29.0 settings `support.telegram_enabled` and
    `support.whatsapp_enabled` now apply only to such server-file connections never switched on the page.
  - Approvals: when no other active person holds the permissions to decide a request, its maker sees Approve and
    Reject with a required reason; the request is stored as `decided_alone` and audited as
    `approvals.request.decided_alone`. The second-person rule returns by itself once another administrator exists.
    The same for verifying a partner's file. API: `alone: true` on `/approvals/:id/approve|reject` and
    `/partners/parts/:part/:id/decide`.
- Verified: `support-channels.spec.ts` (add with a refused and a good token, encryption at rest, masked view, version
  conflicts, https-only webhook connect with the stored secret, switched-on bot answering, keep-secret edit, WhatsApp
  required fields, refused token, verify-token handshake, Meta app and business subscriptions, delete; sole
  administrator: refused while a second admin exists, explicit request and reason required, audited, rule restored,
  partner verification), every earlier test, lint, types, console build, smoke, both release checks.
- Not verified: live Telegram and Meta calls (no keys here); the new page in a browser.
- Next: several numbers or bots per messenger if needed; seller replies; WhatsApp order notifications.

## [0.29.0] · 2026-12-09 · Agent: Claude
- **WhatsApp and Telegram customer support with automatic answers** (DEC-41, MW-23; `docs/rebuild/SUPPORT.md`;
  migration 011, schemas `conversations` and `jobs`; threats T35 and T36).
  - Channel adapters: WhatsApp Cloud API (Meta direct, Graph `v26.0`, signed with `X-Hub-Signature-256`, buttons,
    lists, templates, receipts, senders known only by their business-scoped user ID) and the Telegram Bot API
    (secret-token header, private chats, inline buttons, "share my number", `/start link-…`). Webhooks
    `/api/v1/conversations/webhooks/{whatsapp,telegram}` check the raw body, store each event once and answer at
    once; a durable PostgreSQL job queue (`jobs.queue`, retry with backoff) does the work.
  - Bot: menu (track an order, returns and refunds, talk to a person, connect my account), order numbers typed
    directly, STOP and START (append-only consent log), a reply budget per contact per hour.
  - Trust: unlinked (no order data); linked by the sender's own phone number (masked facts); verified by a one-time
    code from **My account** (full facts; hashed, 10 minutes, used once, 5 wrong codes lock linking for an hour).
    A forwarded contact card never links.
  - Handoff: on request, after `support.handoff_after_failed` misunderstandings, or on a grievance; queues Customers,
    Partners and Grievances scoped to the place; desk hours and first-response clock; grievance 48-hour clock.
    Console **Support inbox**: take, reply, private notes, hand back to the bot, resolve, unassign; WhatsApp's
    24-hour window enforced (only the follow-up template after it).
  - Optional Claude answers (`AI_PROVIDER=anthropic` and setting `support.ai_enabled`, both off by default): tools
    limited to the linked customer's orders and returns, personal data masked, refusal or failure hands over.
  - Roles Support agent, Support lead, Grievance officer; permissions `support:conversations:read|reply|manage`;
    settings group "Customer support" (channels off until keys are set and a second person switches them on);
    transcripts redacted after `support.transcript_retention_days` (365).
- Verified: `support.spec.ts` (bad signatures refused, handshake, channels off, menu and duplicate events, forwarded
  contact refused, own orders only, link code and lockout, BSUID-only sender, out-of-order receipts, partner routing,
  STOP and START, handoff and place-scoped inbox, 24-hour window and template, grievance, AI through a test agent,
  unlinking, retention, job retry), `conversations/responder.spec.ts`, every earlier test, lint, types, console build,
  both release checks.
- Not verified: live Meta, Telegram and Anthropic calls (no keys here); the console inbox in the browser test.
- Next: WhatsApp order notifications (shipped, delivered) with approved utility templates; seller replies from the
  partner workspace; move the job queue to the worker if load needs it.

## [0.28.0] · 2026-12-08 · Agent: Claude
- **Phase 3 complete: fulfilment, GST invoices, returns, refunds and credit notes** (DEC-40, MW-22;
  `docs/rebuild/PHASE3.md`; migration 010, schemas `fulfilment` and `invoicing`, table `payments.refunds`).
  - Seller order flow: accept, reject (stock released; money paid online refunded automatically), pack, dispatch, by
    the selling partner's staff or `orders:manage`. Dispatch takes the held stock out of its location, books the
    shipment through the courier adapter (manual courier and AWB, or sandbox off production) and issues the tax
    invoice in the same transaction. Tracking: in transit, out for delivery, delivered (cash on delivery recorded as
    collected), failed, returned to seller (restock, credit note, refund).
  - GST invoices and credit notes: gap-free series per seller and financial year (`GI/26/1`, `P1001/26/1`, `…/C1`),
    at most 16 characters; CGST and SGST inside a state, IGST across; seller GSTIN for the dispatch state, GETITALL's
    from the new per-state setting `invoices.getitall_gstin`; never edited (database trigger). Console invoice page to
    print or save as PDF.
  - Returns within each category's return days (`returns.open`): asked by the buyer, approved and received by the
    seller or staff, restocked to the location the stock left from (or not), credit note, refund; order marked
    returned when every unit is back.
  - Refunds: never more than was received; gateway refunds claimed before sending (never sent twice), finished by the
    gateway's answer or its signed refund webhook; cash refunds by bank transfer with its reference; returns and late
    payments above `payments.refund_approval_paise` (₹5,000) need a second person (`payments:refund`); a paid order
    can now be cancelled before dispatch and is refunded automatically. Threats T33 and T34 covered.
- Verified: `phase3.spec.ts` (the exit path search → pay → accept → pack → dispatch → deliver → return → refund with
  stock, invoice and credit note; seller separation; CGST/SGST arithmetic and the financial year; rejection,
  cancellation, cash on delivery, return to seller, second-person refund), `payments/gateways.spec.ts` (refund events),
  every earlier test, the browser test (fulfil, invoice, return, refund), lint, types, both release checks.
- Not verified: live Razorpay and Cashfree refunds (no keys here; the exit gate's real-money run needs the owner's
  keys); interstate supply in the browser (covered by the arithmetic test only).
- Next: Phase 4 (services and bookings), or a courier aggregator and buyer messages if the owner wants them first.

## [0.27.0] · 2026-12-08 · Agent: Claude
- **Phase 3 checkout, payments and orders** (DEC-39, MW-21; `docs/rebuild/PHASE3.md`; migration 009, schemas `orders` and
  `payments`).
  - Checkout turns the caller's cart into one order per seller (OD-…) under one checkout and payment (CO-…), each line
    frozen with the resolver's price, GST rate, HSN, price list and return days. The same idempotency key returns the
    same checkout; a cart changed since it was shown is refused. Ordering only where `feature.customer_ordering` is on.
  - Stock is held per order while the customer pays (`checkout.payment_minutes`, 15) and kept from payment to dispatch.
    Unpaid checkouts expire (every minute, and before each checkout): orders cancelled, stock released. A payment that
    arrives after expiry places the orders if the stock can be held again, otherwise marks the checkout for refund.
  - Payment gateways behind one adapter: Razorpay (Orders API, webhook signature over the raw body with the webhook
    secret) and Cashfree (PG API 2023-08-01, signature over timestamp and raw body with the client secret), plus a
    sandbox for tests and staging that is refused on production. Settings `payments.gateway` (sandbox) and
    `payments.gateway_fallback` (none) per place; keys `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`,
    `RAZORPAY_WEBHOOK_SECRET`, `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY`, `CASHFREE_ENV` in `platform.env`.
  - Webhooks at `/api/v1/payments/webhooks/{razorpay|cashfree}` are read as raw bytes; the signature is checked first,
    each event is stored once, and the amount and order must match our record. The customer's return asks the gateway
    for the state, never the browser.
  - Cash on delivery per place (`payments.cod_enabled`, off) up to `payments.cod_max_paise` (₹5,000).
  - Append-only money ledger and order history (database triggers). Buyers see their orders, seller staff only their
    partner's, staff with `orders:read` their places; unpaid or cash-on-delivery orders can be cancelled before
    dispatch. Permissions `orders:read`, `orders:manage`, `payments:read`.
  - Console: Checkout (address, phone, pay online or cash on delivery; sandbox payment on test servers) and Orders (mine,
    a seller's, every order in scope). Threats T3 and T12 now covered.
- Verified: `orders/checkout.spec.ts` (two sellers, one payment; idempotency; changed cart; stock held; forged and
  wrong-amount webhooks change nothing; replayed event ignored; seller separation; expiry releases stock; late
  payment holds it again; COD on and off, limit, cancel; ordering closed), `payments/gateways.spec.ts` (Razorpay and
  Cashfree signatures, parsing, rupee conversion, gateways only with keys, no sandbox in production), every earlier
  test, the browser test (checkout, sandbox payment, order), lint, types, both release checks.
- Not verified: live Razorpay and Cashfree calls (no keys here; request shapes follow their published APIs); the
  gateways' own payment windows in the console (customer website and apps).
- Next: 0.28.0 seller order flow, courier and tracking, GST invoices, returns, refunds, credit notes, exit test.

## [0.26.0] · 2026-12-08 · Agent: Claude
- **Phase 3 opens: stock, shop and cart** (DEC-37, MW-19; `docs/rebuild/PHASE3.md`; migration 008, schemas `inventory`
  and `cart`).
  - Stock locations of GETITALL or a partner (warehouse, dark store, shop, partner store, supplier). A location serves
    its own place and every place below it, plus listed extra places; nearest first, then priority.
  - Append-only stock ledger (receive, adjust, write-off, reserve, release, dispatch, return) with the level after each
    movement, written with the level in one transaction; the database refuses negative stock, reserving more than is on
    hand, and any update or delete of a movement. Write-offs and corrections down by more than
    `inventory.write_off_approval_units` (50) wait for a second person. Partner staff keep only their own stock.
  - Reservations by reference with expiry (nearest location first, split across locations when needed), release, keep,
    dispatch and restock, and release of expired holds: ready for checkout in 0.27.0.
  - Shop: public search and product pages for an area or pincode, showing only what sells there with the resolver's
    retail price, the seller and stock.
  - Cart: one open cart per person and per account they buy for; delivery area by pincode; every line priced by the
    resolver and checked against the seller's stock at the place; grouped by seller with totals and GST; every
    problem that would stop checkout listed. Settings `inventory.untracked_sells` (on, per place), `cart.max_lines` (100);
    `cart.unified_multi_seller` honoured.
  - Console: Stock (locations, levels, receive, correct, write off, ledger) and Shop (pincode, search, product page,
    cart). Role `stock_controller`; permissions `inventory:read`, `inventory:manage`. Threats T31, T32.
- Verified: `cart/stock-cart.spec.ts` (locations by place, ledger and append-only trigger, second-person write-off,
  shop by place, cart pricing, packs, stock limits, untracked stock by setting, partner stock separation, account
  buyers), every earlier test, the browser test (stock receipt, shop search, cart), lint, types, both release checks.
- Not verified: search speed with a large catalogue (word matching over at most 400 candidates per search).
- Next: 0.27.0 checkout, payments and orders split by seller.
## [0.25.1] · 2026-12-08 · Agent: Claude
- **Same site on a second domain** (DEC-38, MW-20). `bash ./getitall alias add abcxyz.in www.abcxyz.in` makes the
  public site answer on those names too, as a full copy (not a redirect) from the same server and database. It adds
  the names to the address line of the Caddy block that already serves `getitall.in`/`www.getitall.in`, so headers,
  the Host the app expects and compression are identical. It refuses a name another Caddy site serves (admin,
  console), never removes `getitall.in`/`www.getitall.in`, validates the whole configuration, keeps a backup,
  restores it if validation or the reload fails, then checks `https://HOST/` on the server. `alias list` shows the
  names, `alias remove HOST...` undoes it, `--like HOST` picks the block when the public site uses another name.
  Owner steps (DNS records, commands, search-engine note): `docs/second-domain.md`.
- No application change: the 0.16 public routes are host-agnostic behind Caddy (relative links, no cookies, CORS or
  payment callbacks on them). Sign-in stays on `admin.getitall.in` and `console.getitall.in`.
- Verified: `site-alias.sh` against a sandbox Caddy folder holding a storefront and an admin site, with stand-ins for
  `caddy`, `systemctl` and `curl`: list; add two names (mixed case); re-add (no change); refuses `admin.getitall.in`,
  a bad name and removing either main name; restores the file byte for byte when validation or the reload fails;
  removes the names back to the original file; refuses when two blocks claim the public site; `--like`. Both
  release checks, lint.
- Not verified: real Caddy, Let's Encrypt and DNS for the new domain on core-node (owner steps).
- Next: if the new platform's shop is to run on both domains, its allowed hosts, cookie and payment return URLs
  must come from a domain list setting (DEC-38).

## [0.25.0] · 2026-12-08 · Agent: Claude
- **Phase 2 complete** (DEC-36, MW-18; `docs/rebuild/PHASE2.md`; migration 007, schemas `academy` and `imports`).
  - Academy: training modules and short tests per skill, written by trainers (new role `trainer`, permissions
    `academy:read` and `academy:manage`). Tests are marked on the server and the answers never reach the person taking
    them; a failed attempt waits `academy.retake_wait_minutes` (60). A pass grants the skill; a trainer can grant one by
    hand with a note and an expiry, or revoke it with a reason.
  - Skill gating: an offer for a service sells only while someone on the partner's team (owner or technician) holds
    every skill the service names. Risky setting `academy.skills_required` per place (on).
  - Bulk import of products from CSV (`catalogue:import`): template per category (attributes as `attr_<code>`), one
    row per variant. The check runs the real import inside a rolled-back savepoint, so every error is reported on its
    row and nothing changes; the file can be downloaded back with an errors column. Modes add, update, add and update;
    a blank cell keeps the current value; variant ids and packs are kept. Apply is all or nothing (a second person
    approves when the importer may not publish or second-person publishing is on). Revert retires what was added and
    restores what was updated, refused as a whole while any item changed since. `imports.max_rows` (5,000).
  - Assortments: named item lists applied to an account or buyer group, limiting them to it or only listing it. The
    price answer and quote lines refuse items outside a limiting assortment; retail is never limited.
  - AMC templates: covered services, visits a year, response time, parts, price a year or month, per site, buyer
    types; draft until a reviewer activates it (sold and scheduled from Phase 4).
  - Console: Academy, Assortments, AMC templates, Bulk import. Threats T28 to T30.
- Verified: `phase2.spec.ts` (skill gating, a 500-row file with errors then corrected, imported, updated, reverted,
  second-person import, institution assortment and quote, AMC), `imports/rules.spec.ts`, every earlier test, the
  browser test (import errors, assortment, academy), lint, types, both release checks.
- Not verified: imports of tens of thousands of rows on the production server (5,000 rows is the default limit).
- Next: Phase 3 (orders, cart and checkout), as in the blueprint.

## [0.24.0] · 2026-12-07 · Agent: Claude
- **Phase 2 partners** (DEC-35, MW-17; `docs/rebuild/PHASE2.md`; migration 006, schema `partners`).
  - Partners of five types (supplier, distributor, service company, individual professional, centre; one partner can
    be several), numbered PT-1001 onwards, looked after by a state, city or area team. Each type opens for
    applications per place (`partners.*_allowed`).
  - The file is verified part by part: business details, PAN, GSTIN (check digit; must carry the partner's PAN),
    Udyam, bank account, and documents with expiry dates. Each part is verified or rejected with a reason by someone
    other than the person who entered it; every decision is kept (append-only). Changed business details go back for
    verification.
  - Bank account numbers are stored sealed (AES-256-GCM under `GETITALL_SECRET_KEY`); only the last four digits are
    shown. A new account after a verified one puts payouts on hold until it is verified (Phase 5 honours the hold).
  - Agreement versions per partner type (text, commission, fees), published by `partners:agreements`. Acceptance
    stores the version, time, IP and browser; staff can record a signed paper copy (marked on behalf).
  - Activation only by a second person (`partners:approve`) once everything is in place: verified business details
    and PAN, a GSTIN for the types in `partners.gstin_required_types`, a verified bank account, the documents each
    type needs (`partners.documents.<type>`), the agreement accepted, and at least one place covered.
  - Categories are approved per partner once the licences the category names are verified. Coverage by state, city
    or area, optionally narrowed to pincodes.
  - Offers: a partner offers a product or service, everywhere they cover or in one place, at their own price list
    (price lists now have a seller) or at a price on request, with a minimum order and lead time. An offer sells only
    while the partner is active, of a type that fits, covers the place, is approved for the category, holds every
    licence it needs (verified and in date: an expired licence stops the offer the next day), and, for a brand that
    allows only authorised sellers, owns the brand or holds its verified authorisation. Brands record their owner.
  - "Why this price?" now compares GETITALL's own lists with every partner offer that may sell here, chooses the one
    shown first by the existing setting `catalogue.offer_ranking` (lowest price, nearest, own stock first; best rating
    falls back to lowest price until ratings in Phase 5), applies the partner's minimum order, and lists every
    partner that cannot sell there and why.
  - The fourth availability switch: setting `availability.needs_partner_offer` (off by default; switch on per city
    once its partners are onboarded) makes an item available only where a verified partner offers it.
  - Partner workspace inside the console ("My partner business", for people who are not GETITALL staff): their own
    file with every reviewer's reason, documents, accepting the agreement themselves, pausing offers. The API already
    lets a partner's owner keep coverage, team and offers; the separate partner site comes later.
  - Roles `partner_onboarding_officer` and `partner_approver`; permissions `partners:read|manage|verify|approve|agreements`.
  - Console: Partners, Expiring partner documents (window: `partners.document_reminder_days`), Partner agreements,
    My partner business; a seller on price lists; the brand owner; partner offers on "Why this price?".
- Verified: 59 API tests (new: the full partner flow with four partner types, partner rules unit tests), browser test
  (adds a partner and its PAN; the person who entered it cannot verify; a second admin verifies), lint, types, smoke,
  both release checks.
- Not verified: on core-node (owner runs the update below); document expiry reminders by message (listed in the
  console for now). Next: 0.25.0 bulk upload, academy, assortments, AMC templates and the Phase 2 exit test.

## [0.23.0] · 2026-12-07 · Agent: Claude
- **Phase 2 pricing and buyers** (DEC-34, MW-16; `docs/rebuild/PHASE2.md`; migration 005, schemas `pricing` and
  `accounts`).
  - Price lists for everyone, a buyer type, a buyer group or one account (contract prices), for the platform or a
    state, city or area, with GST included or not and optional start and end dates (scheduled changes). Lines per
    variant and pack with a struck-through price, volume breaks and minimum, maximum and step quantities. Never above
    MRP. Rules fill a list from another (business = retail − 8%, rounded to ₹…9) and keep prices set by hand.
  - A second person approves changes to live prices beyond 20% (`pricing.max_change_bp`) and quotes more than 10%
    below list (`pricing.quote_discount_approval_bp`). Every price a line ever had is kept (append-only history).
  - "Why this price?": one fixed order (accepted quote, account, group, buyer type, everyone; narrowest place;
    newest; volume break), the price with and without GST, the total, every list considered and why it lost, and why
    an item cannot be bought (account not active, buyer type off at the place, not available, quantity rules).
  - Quotes for accounts: catalogue or free-text lines, Good, Better and Best options, validity (setting
    `pricing.quote_validity_days`), send, accept or decline (recorded by staff for now), back to draft.
  - Business and institution accounts: sites with GSTIN (check digit and state code checked, placed in their area
    by pincode), people with roles per site, agreements, payment terms and buying rules (recorded; enforced from
    Phase 3, credit from Phase 5), activation only by a second person with `accounts:verify`. Buyer groups.
  - Roles `pricing_manager` and `institutional_sales`; permissions `pricing:read|manage|quotes`,
    `accounts:read|manage|verify`. Settings group Pricing (also `pricing.business_gst_display`).
  - Console: Price lists, Why this price?, Quotes, Business and institution accounts, Buyer groups.
- Fix: people who may read the catalogue only in their own city (city and area managers, auditors) were refused the
  catalogue screens; the catalogue and price lists are now readable by anyone who holds the read permission anywhere.
- Verified: 53 API tests (new: the full pricing and accounts flow, pricing rules and GSTIN unit tests), browser test
  (adds a price list, refuses a price above MRP, explains the price for an area, creates a business account and sends
  it for verification), lint, types, smoke, both release checks.
- Not verified: on core-node (owner runs the update below). Next: 0.24.0 partners.

## [0.22.0] · 2026-12-07 · Agent: Claude
- **Phase 2 begins: the catalogue** (DEC-33, MW-15; `docs/rebuild/PHASE2.md`). One category tree for products and
  services (migration 004, schema `catalogue`) with HSN/SAC, GST rate, packaged-goods flag, return days, buyer types
  and seller documents, inherited down the tree; attributes (text, number, choice, yes/no, date) that can be required,
  make variants, filter or stay internal; brands and technician skills.
  - Listings keep a draft beside the live version. A publish check lists what is missing (Legal Metrology label facts
    for packaged goods, HSN/SAC and GST, required attributes, service duration, pricing method, skills, parts).
    A catalogue reviewer publishes at once; the risky setting `catalogue.publish_second_person` sends every publish
    to Approvals instead. Pause, resume, retire; variants and packs no longer in a draft are retired, not deleted.
  - Products: variants with MRP (paise), net quantity, barcode, weight and size; packs (single, box, carton) with
    buyer types and minimum, maximum and step quantities. Services: options with duration, pricing method, inclusions,
    exclusions, checklist, crew, equipment, skills, parts, add-ons.
  - Availability by place: switch a category or listing on or off for the platform, a state, city or area, for chosen
    buyer types and dates; "off" above wins; an explanation shows why a listing is or is not offered at a place.
  - Settings stored now for the next releases: buyer types by place (`buyers.*`, retail on, business and institution
    off) and offer ranking (`catalogue.offer_ranking`).
  - Roles `catalogue_manager` and `catalogue_reviewer` (department Catalogue and content); permissions
    `catalogue:read`, `catalogue:manage`, `catalogue:review`, `catalogue:availability` (by place).
  - Console: Catalogue categories, Products and services, the listing editor, Availability by place, Brands and
    skills; global search finds listings.
- **Authenticator optional** (owner direction): required for a person once they add one (Change password ›
  Authenticator, removable with a current code), or by the risky settings "Authenticator required for all staff"
  (now off by default) and "Authenticator required for these roles". Threat T22.
- Server: `bash ./getitall platform admin setting KEY [VALUE [PLACE_ID]]` shows or changes any setting as audited
  break-glass (needed while there is only one administrator to approve risky settings).
- Verified: 46 API tests (new: catalogue flow end to end, optional authenticator, content and availability rules),
  browser test (adds a category, drafts, checks and publishes a product, switches the category on, explains it for
  an area), lint, types, smoke, both release checks.
- Not verified: on core-node (owner runs the update below). Next: 0.23.0 pricing and buyers.

## [0.21.0] · 2026-12-07 · Agent: Claude
- Login by **user ID and password** is now the main method (owner direction; DEC-32, MW-14). Mobile-code login
  stays built but is switched off by default (setting "Log in with a mobile code"); email login is planned. User ID
  login stays on whenever every method is off, so nobody is locked out. The staff authenticator is unchanged.
  - Passwords: scrypt hashes (migration 003, new table `identity.password_credentials`), minimum length, lock after
    wrong passwords and lock time as settings; unknown user IDs answer like wrong passwords; threat T20.
  - Server: `bash ./getitall platform admin set-login PHONE USER_ID` asks for the password twice (hidden) and sets
    it; `admin staff` shows user IDs; `admin login-code` explains when mobile codes are off.
  - Console: user ID login page (mobile code link only when that method is on); "Change password" for everyone;
    People and access › Set user ID / Reset password gives a first password that must be replaced at first login
    (after the authenticator), ending the person's sessions. For someone who holds a role and has logged in before,
    a password reset or authenticator reset waits for a second administrator (one administrator cannot take over another);
    the risky setting `identity.recovery.second_person_required` (on by default) lets the owner switch that off.
    Every credential reset, including the server command, ends the person's existing sessions.
  - API: `GET /auth/methods`, `POST /auth/password/login`, `POST /auth/password/change`,
    `PUT /identity/people/{id}/login`; new error codes `login_method_disabled`, `password_change_required`.
- Verified: 39 API tests (new: user ID login, lockout, admin-set passwords, methods switch and failsafe, the server
  command; scrypt and password rules), browser test now logs in three people by user ID (two replace an
  administrator-set password), lint, types, smoke, both release checks.
- Not verified: on core-node (owner runs the update and `set-login` below).

## [0.20.1] · 2026-12-07 · Agent: Claude
- Fix: the pre-migration backup failed on core-node with `could not translate host name "…@127.0.0.1"` after the
  database password was changed to one containing "@". The application accepted the URL, but pg_dump reads the
  password only up to the first "@". The deploy now passes the connection to pg_dump as PG* variables parsed exactly
  as the application parses `DATABASE_URL` (`bin/db libpq-env`), so any password works with or without
  percent-encoding; the values never reach the terminal. The restore drill uses the local socket (no password); root pipes the backup in, so the backup folder stays root-only.
- New: `bash ./getitall platform domain console.getitall.in` publishes the console and API over HTTPS through the
  server's Caddy, beside the 0.16 sites (DEC-31, MW-13). It refuses a host name another Caddy site already serves,
  validates the whole configuration before switching, keeps a backup, restores it if Caddy rejects the reload, and
  checks `/health` over HTTPS. `platform domain remove HOST` undoes it. DNS steps: `SERVER_SETUP.md` section 7.
- Verified: new test for `libpq-env` ("@", percent-encoding, `sslmode`, shell quoting of hostile values, the CLI
  output); `domain.sh` against a sandbox `/etc/caddy` with the 0.16 storefront and admin sites (refuses
  `getitall.in` and `admin.getitall.in`; adds, re-adds and removes `console.getitall.in`; restores everything when
  validation or the reload fails), using stand-ins for `caddy` and `systemctl`; full suite, lint, types, smoke,
  browser test, both release checks.
- Not verified: real Caddy and Let's Encrypt on core-node, and the Cloudflare DNS record (owner steps).

## [0.20.0] · 2026-12-07 · Agent: Claude
- Build Phase 1 complete in code: the Core Eye console (`apps/console`, Next.js 16, React 19) served by the API at
  `/console` (DEC-30, MW-12). The exit gate now passes by clicking. Status: `docs/rebuild/PHASE1.md`.
  - **Login:** mobile number → login code → authenticator app (QR set-up the first time, then a code every login).
    Until an SMS provider is chosen, codes come from `bash ./getitall platform admin login-code PHONE`.
  - **Screens:** home (my access, waiting approvals), places (tree, add state/city/area/centre, edit status,
    pincodes, polygons, centre service areas, "which area serves this pincode"), people and access (add, edit,
    disable, reset authenticator, request and revoke roles by place), departments and roles (permission changes go
    to approval), settings centre (any place, where each value comes from, schedule, reset, history), approvals
    inbox (the maker can only cancel), audit log (filters, older pages), global search.
  - **Security:** the session is an HttpOnly, SameSite=Strict cookie that page scripts cannot read; changes with
    it need the console header (CSRF); strict Content-Security-Policy. New threat T19. Apps keep Bearer tokens.
  - **API additions:** `session: "cookie"` on `/auth/otp/verify`, `GET /identity/permissions`,
    `GET /geography/centres/{id}/areas`.
- Server: `bash ./getitall platform restart` reloads `platform.env` (for example after a database password change);
  `platform status` now shows the health answer even on 503, so the reason is visible, and how to open the console.
  The deploy builds the console and refuses a release without it.
- Tests: 35 API tests (new: cookie session and CSRF, console serving and CSP, permission catalogue, centre areas);
  smoke test checks the console is served; new Playwright browser test `scripts/browser.mjs` runs the Phase 1 gate
  end to end in Chromium with two admins (log in with authenticator, add state, city and area, check a pincode,
  add people, request a role, second admin approves it and a risky setting, audit and search), failing on any
  browser console or CSP error; CI runs it and keeps screenshots.
- Phase 0 status refreshed (deployed on core-node; first design tokens in the console stylesheet).
- Not verified: the deploy on core-node itself (owner runs the update below); the console on a phone-sized screen
  beyond a CSS check.
- Next: Phase 2 (catalogue and partners), after the commerce-engine trial of ADR 0001.

## [0.19.1] · 2026-12-07 · Agent: Claude
- Fix: the pre-migration backup on core-node failed with "pg_dump version 14.25 … server version 18.7 … aborting",
  because Ubuntu's wrapper picked the older client, so 0.19.0's migrations never ran. The deploy now asks the
  database for its major version (`bin/db server-major`) and uses `/usr/lib/postgresql/<major>/bin/pg_dump`,
  stopping before any change with the package to install if that client is missing.
- `platform admin` commands say "run bash ./getitall platform update first" instead of a stack trace when the
  migrations have not run yet, and now await their transaction before closing (in 0.19.0 `bootstrap-owner`,
  `grant` and `reset-mfa` could exit silently without doing anything, depending on timing); command output is
  flushed before exit.
- `docs/rebuild/SERVER_SETUP.md`: GETITALL's own PostgreSQL 18 cluster on port 5435 (`pg_createcluster`), PostGIS
  extension, version-matched `pg_restore` in the restore drill.
- Verified: new `server-major` test against PostgreSQL; the full suite twice in a row (32/32); the version pick against a local PostgreSQL 16 with only
  `/usr/lib/postgresql/16/bin/pg_dump`; full suite, lint, types, smoke, both release checks.
- Not verified: the deploy on core-node itself (owner runs the update below).

## [0.19.0] · 2026-12-07 · Agent: Claude
- Build Phase 1, back end: the platform core runs on PostgreSQL (DEC-29, MW-11). Status per deliverable in
  `docs/rebuild/PHASE1.md`; endpoints in `docs/rebuild/API_CONTRACT.md`. The 0.16 build is unchanged.
  - **Login.** Phone one-time codes with limits from settings, sessions stored as hashes, staff second factor with
    authenticator apps (secrets encrypted with `GETITALL_SECRET_KEY`, which the deploy now creates), customer
    self sign-up switch.
  - **Access.** Departments (22 seeded), roles with levels, permissions as data (`packages/permissions`), role
    assignments scoped to a place (and organisation for partners); one access check in every service; lists
    filtered and phone numbers masked by scope.
  - **Maker-checker.** Role grants, role-permission changes and risky settings wait for a different person who
    holds the permission in that place; nobody can grant beyond their own access.
  - **Geography.** Country > state > city > area > centre with statuses, GST state codes, pincodes (one open area
    each), GeoJSON polygons, centre types and served areas; address-to-area resolution.
  - **Settings engine.** 22 settings and feature switches (D-1, D-3, D-4, D-5 defaults), scopes with inheritance,
    scheduled changes, reset, history.
  - **Audit log** append-only by database trigger; **messaging adapter** (`log`, signed `webhook`); **global
    search**; **server admin commands** `bash ./getitall platform admin bootstrap-owner | grant | staff | reset-mfa |
    login-code`.
  - Review fixes (Codex on PR 12): codes and full numbers never logged (codes come from `admin login-code` until an
    SMS provider is connected); wrong authenticator codes lock the factor across sessions and log the person out
    (settings `identity.mfa.max_failures`, `identity.mfa.lock_minutes`); person detail masked like the list for
    scoped readers; settings stored as an append-only timeline so a scheduled reset survives later changes;
    overlapping polygons resolved by real area.
  - Migration `002_platform_core.sql` (module schemas audit, geography, identity, approvals, settings, notifications).
- Verified: 31 tests with PostgreSQL 16 locally (PostgreSQL 18 in CI), including the Phase 1 gate end to end over
  HTTP (owner bootstrap, places, people, roles, approvals, scoped city manager, settings inheritance and schedule,
  audit, disable), login-code limits, RFC 6238 vectors, permission matrix; lint, types, smoke test, both release checks.
- Not verified: the deploy on core-node with PostgreSQL 18 (owner runs it); real SMS delivery (no provider yet).
- Next: console screens (0.20.0), then Phase 2 (catalogue and partners). Owner: install PostgreSQL, bootstrap the
  owner, add a second administrator, choose an SMS provider.

## [0.18.0] · 2026-12-07 · Agent: Claude
- Build Phase 0, engineering half: the new platform's foundation runs next to the 0.16 build (DEC-28, MW-10). Nothing
  a customer, partner or operator sees changes; the 0.16 build keeps serving on port 18981.
  - **Monorepo and skeleton.** npm workspaces with `apps/api` (NestJS 12: `/health`, `/api/v1` prefix, JSON logs,
    request IDs, security headers, clean shutdown), `apps/worker` (heartbeat, clean shutdown), `packages/env`
    (validated settings, release info) and `packages/db` (PostgreSQL pool and migration runner: ordered, once,
    advisory lock, SHA-256 checksums so an edited migration is refused, one transaction each). First migration
    `db/migrations/001_platform_foundation.sql` (release log). Node.js 24.22.3 pinned in `.nvmrc`; TypeScript 7.
  - **Checks.** `.github/workflows/platform.yml`: `scripts/release-check.mjs` (moved from the templates; package
    versions, CHANGELOG, IDs, migration numbering), header lint, types, unit tests against PostgreSQL 18, an
    end-to-end smoke test of the built API and worker, migrations applied twice. The 0.16 checks stay.
  - **Deploy beside the 0.16 build.** `bash ./getitall platform update | rollback [REVISION] | status` with
    `scripts/deploy.sh` (immutable release, checksummed Node.js, backup and migrate when a database is configured,
    health check of the exact revision, automatic restore) and `scripts/rollback.sh`; hardened systemd units in
    `infra/systemd/`; Caddy example in `infra/caddy/`; `docs/rebuild/SERVER_SETUP.md` rewritten for real use.
  - **Design records.** ADRs 0001 to 0004 for blueprint decisions D-6 to D-9 (proposed; owner signs), data model
    draft, API contract with `openapi.yaml`, threat model first pass, Phase 0 status and the 0.16 carry-over list
    (D-13) in `docs/rebuild/PHASE0.md`.
- Verified: `npm run lint`, `npm run typecheck`, `npm test` (14 tests, database tests against a local PostgreSQL 16),
  `npm run test:e2e`, migrate and status commands, both release checks, the 0.16 suite (63 tests) and
  `bash -n` on every script.
- Not verified: `scripts/deploy.sh` and `scripts/rollback.sh` on a real systemd server (the build steps were rehearsed
  locally); PostgreSQL 18 locally (CI uses it). Design system, wireframes and the commerce-engine spike are not
  started (they need a designer and two developers; see PHASE0.md).
- Next: owner runs the first platform deploy and a rollback drill on core-node, signs or amends the ADRs, adds the
  "Platform checks" job to branch protection; then Phase 1 (identity, permissions, geography, settings engine,
  audit).

## [0.17.0] · 2026-12-06 · Agent: Claude
- Rebuild opened: requirements, build blueprint and the multi-AI build process are in `docs/rebuild/` (DEC-27, MW-9).
  The 0.16 code keeps running unchanged on the server until Build Phase 0 delivers the new application; nothing a
  customer, partner or operator sees changes in this release.
  - **One rulebook for every AI tool.** `AGENTS.md` rewritten for the rebuild, with a transition section; `CLAUDE.md`,
    `GEMINI.md`, `.github/copilot-instructions.md` and `.cursor/rules/getitall.mdc` point to it. Work is claimed on a
    GitHub issue (`claimed:<agent>`) before branching.
  - **GitHub enforcement.** `.github/CODEOWNERS` (owner review for payments, finance, identity, permissions,
    migrations, scripts, CI); new pull request and work-item templates; `release-tag.yml` tags every merge
    `v<VERSION>`, as in COREI-OS-MINI.
  - **Templates for Phase 0** in `docs/rebuild/templates/`: new CI, release check, deploy and rollback scripts,
    systemd units, Caddyfile; first server setup in `docs/rebuild/SERVER_SETUP.md`.
- Verified: legacy test suite and `node ops/release-check.mjs --base origin/main`; the new release check against a
  scratch repository (OK for a correct branch, six problems found on a broken one); `bash -n` on the deploy scripts.
- Not verified: the new deploy and rollback scripts on a server (they need the Phase 0 application); tag `v0.16.0`
  could not be pushed from the build environment and is created by the owner (see the pull request).
- Next: owner turns on branch protection and creates the labels; Build Phase 0 (decisions D-6 to D-9, data model,
  design system, repository skeleton, CI and deploy in place).

## [0.16.0] · 2026-12-06 · Agent: Claude
- Invoice models selectable in settings (MW-8). Owner decision O-3 answered on 6 Dec 2026: build every option and keep
  them all open (DEC-26). Gap G-05 stays partly closed.
  - **Three models, per city and category.** Platform settings › GST and invoicing › Invoice model. *GST law per line*
    (the default, as before): distributors invoice goods, providers invoice services, the platform invoices s.9(5)
    services and its commission. *Platform as agent*: the same documents in the partner's name, issued by the platform
    on its behalf (the invoice says so). *Platform buys and resells*: the platform invoices the customer itself; the
    partner is paid the price less the platform margin, with no commission invoice, TCS, s.194-O TDS or s.9(5)
    amount, and the payout statement lists the purchase invoice the platform expects from the partner (by line,
    at each line's GST rate) to match before claiming input tax credit.
  - **Rules work like payment routes.** The most specific scope wins (city and category, category, city, everywhere);
    a new rule replaces the old one for its scope, a withdrawn rule falls back, and the history is kept.
  - **Fixed per order or booking.** A product order's model is fixed at checkout (a cart whose items fall under
    different models is refused, so they are checked out separately); a booking's at its first invoice. It never
    changes, so credit notes and supplementary invoices always come from the same issuer. The law still wins: under the agent model, s.9(5)
    services are invoiced by the platform.
- Migration 016 (additive). Older releases read every document as before.
- Tests: 63 (61 existing pass; ledger and backup expect 16 migrations; 2 new in `invoice-models.test.mjs`, including
  the review fix: a cart mixing items under different models is refused at checkout).
- Verified: full suite; release check; browser smoke of the settings section and a reseller statement; rollback
  0.16.0 → 0.15.0 → 0.16.0.
- Not verified: Ubuntu install; a chartered accountant's review of each model (the agent wording, reseller purchase
  invoices, and s.194Q TDS on purchases, which may apply to a reseller above the turnover limit and is not computed).
  After a rollback, 0.15.0 treats a reseller order it settles as a marketplace order (commission invoice and TDS).
- Next: refunds through the provider; settlement-break resolution; live-mode readiness checklist for the owner.

## [0.15.0] · 2026-12-06 · Agent: Claude
- Stage 4 · Real payments, sandbox (MW-7). Gap G-07 partly closed. Owner decision O-2 answered on 6 Dec 2026: build
  every option and keep them all open (DEC-23). Still sandbox only: no live keys, no network calls.
  - **Every provider behind one contract (DEC-23).** Razorpay Route, Cashfree Easy Split, PayU Split Payments, Juspay
    (orchestration across gateways), a self-managed nodal or escrow bank account, and the existing simulator. Each
    declares what it can do (split at order, split after payment, hold and release, reversals, methods) and how its
    webhooks are checked. Request and webhook shapes follow each provider's public documentation; they are modelled,
    not certified.
  - **Routing per city and category.** Platform admins open `/payments-setup` (link "Payment providers") and set an
    ordered provider list for any city, any category, or both. The most specific route wins; a new route replaces the
    old one for that scope and the history is kept. With no route, the simulator is used as before.
  - **Safe failover (DEC-24).** A definite refusal moves to the next provider at once. No answer leaves the attempt
    "unknown" and nothing else is tried until an operator records what the provider confirmed, so a customer is
    never charged twice. Sandbox switches make a provider refuse or time out, to rehearse both.
  - **Signed, idempotent webhooks.** `POST /api/v1/payment-webhook/<provider>` checks each provider's own signature on
    the raw body (Razorpay HMAC-SHA256, Cashfree timestamp + body, PayU SHA-512 reverse hash, Juspay Basic auth, bank
    HMAC), records each provider event once, matches it to the payment and checks the amount, then records the
    capture or failure exactly as an operator would. Secrets come from `GETITALL_<PROVIDER>_WEBHOOK_SECRET`; without
    one the sandbox derives its own. Admins and operators can send a signed test webhook from the page.
  - **Split settlement with statutory amounts kept back (DEC-25).** Payouts are now net of GST TCS, income-tax TDS and
    the s.9(5) GST the platform owes (DEC-21 said stage 4 must do this). Each approved payout becomes a split
    instruction in the provider's own terms. Routes can send the partner's share at capture (held until the
    maker-checker approval) or after delivery. Payout statements show the amounts kept back.
  - **Daily reconciliation.** Finance pastes a provider's daily report (`kind,reference,amount,fee,fee_tax`). Every
    capture, refund and transfer is compared with our records, fees are totalled, and each difference is recorded
    as a break (missing at the provider, unexpected at the provider, amounts differ). Nothing is corrected
    automatically. The page shows the sandbox report for each provider.
- Migration 015 (additive). Payment, journals and payouts keep their shape, so 0.14.0 still runs after a rollback.
- Tests: 61 (57 existing pass, 3 of them updated because payouts are now net of TDS and s.9(5) GST; 4 new in
  `gateways.test.mjs`, including the review fixes: approval, split and statement use the amounts preparation kept
  back even if rates change in between; money that arrives after a failure is recorded and refunded; a second
  capture for an already-paid payment is flagged for a refund, never recorded twice).
- Verified: full suite; release check; browser smoke of `/payments-setup`; rollback 0.15.0 → 0.14.0 → 0.15.0.
- Not verified: any provider's real sandbox or production API; a public webhook ingress (webhooks need direct
  access like every private route); Ubuntu install. Juspay's Basic auth does not sign the body, so live use must
  confirm each Juspay event with its order status API. The nodal or escrow option needs RBI payment-aggregator
  authorisation or a bank escrow arrangement and legal sign-off. TCS, TDS and s.9(5) rates and bases need a
  chartered accountant's review. Legacy (pre-0.9) sales are not routed or withheld.
- Next: 0.16.0 invoice models selectable in settings (O-3: GST law per line, platform as the sellers' agent,
  platform buys and resells); refunds through the provider; settlement-break resolution workflow.

## [0.14.0] · 2026-12-06 · Agent: Claude
- Stage 3c · Stock locations and a stock ledger (MW-6). Gap G-13 partly closed.
  - **Locations (DEC-22).** Distributors open `/inventory` (link "Stock and locations") to add shops, warehouses or
    dark stores per city, and switch a location off once it holds no stock (the last active one stays). Each business
    gets a "Main store" automatically, holding its existing stock. Adding and switching locations is audited.
  - **Stock moves.** Receive stock at a location, record a physical count, and transfer between locations. Every
    change is an append-only movement with who, when, why and a note. Receive and count change the units for sale;
    a transfer does not. A count can never leave fewer units than customers have already paid for.
  - **Ship from a location.** Shipping a product order now asks where it ships from when there is more than one
    location (default: the first location with enough stock). Restocked returns go back to the location they left.
  - **Promised vs for sale.** For each product: on hand per location, promised to customers (paid or held, not yet
    shipped), for sale, and any difference. Stock edits on the listing page become attributed adjustments.
  - **Unexplained changes surfaced, not hidden.** A change no command explains (for example one an older release made
    after a rollback) is booked as a `reconcile` movement at the next start and listed under "Unexplained changes".
    City operators see every distributor's stock in their city, read-only.
- Migration 014 (additive). The units for sale (`listing.units`) stay the number every release reads and writes, so
  rolling back to 0.13.0 keeps working; the ledger catches up at the next start.
- Tests: 57 (54 existing pass; ledger and backup expect 14 migrations; 3 new in `inventory.test.mjs`, including the
  review fixes: no stock is added at an inactive location, and a legacy sale ships from a location that holds the unit).
- Verified: full suite; release check; browser smoke of `/inventory`; one database 0.14.0 → 0.13.0 (an order shipped
  there) → 0.14.0 books the shipment once.
- Not verified: Ubuntu install; phone layout; very large catalogues (the page lists every product per location).
- Next: O-3 answer; stage 4 real payments (G-07). Still open in G-13: batches and expiry, per-location reservations
  (orders are matched to a location only when they ship), and choosing the nearest location at checkout.

## [0.13.0] · 2026-12-06 · Agent: Claude
- Stage 3b · GST, invoices and statements (MW-5). Gap G-05 partly closed. Owner decision O-3 (who issues invoices) is
  still open; this release uses the recommended answer, "follow GST law per line", as a reversible default (DEC-19).
  - **Tax rules (DEC-19).** Per category: HSN/SAC, GST rate and who pays (the supplier, or the platform under s.9(5)
    for notified home services). Versioned; the deepest category wins. Platform settings › GST and invoicing also
    holds the platform tax profile (GSTIN, commission SAC and GST, TCS and TDS rates) and each city's GST state.
  - **Invoices (DEC-19, DEC-20).** Goods: the distributor's tax invoice (or bill of supply if not registered) at first
    shipment. Services: when done, by the provider, or by the platform for s.9(5) categories unless the provider is
    GST-registered. CGST + SGST within a state, IGST across states. Numbers `INV/2627/000001` and so on, consecutive per
    issuer and financial year. Documents are immutable.
  - **Credit notes.** Refunds after invoicing: returns credited by line, other refunds pro rata, never more than refunded.
  - **Payout statements and commission invoices (DEC-21).** Each approved payout: sales, refunds, commission (with the
    platform's invoice to the partner), payout, and TCS, TDS and s.9(5) GST computed but not yet withheld.
  - **Screens.** `/tax` (link "Invoices and statements") lists documents and statements by role, with a "Needs
    attention" list for staff (missing GSTIN, HSN, profile, city state). Order and booking pages link their
    documents. Documents print from the browser.
- Migration 013 (additive). Startup issues any missing documents, so orders an older release ships after a rollback
  are invoiced at the next start.
- Tests: 54 (50 existing pass; ledger and backup expect 13 migrations; 4 new in `taxes.test.mjs`, one for the review fixes: credit notes reverse a line exactly across unit-by-unit returns, and extras paid in a rework visit get a supplementary invoice).
- Verified: full suite; browser smoke (customer opens the invoice from the order page; admin changes a tax rule); one
  database 0.13.0 → 0.12.0 (order shipped there) → 0.13.0 issues the invoice once, and not again on the next start.
- Not verified: Ubuntu install; phone layout and printing; codes, rates and layouts by a chartered accountant.
- Next: O-3 answer; stage 3c inventory locations (G-13); stage 4 real payments, which must withhold TCS, TDS and
  s.9(5) GST from payouts.

## [0.12.0] · 2026-12-06 · Agent: Claude
- Stage 3a · Partner onboarding (MW-4). Gap G-06 partly closed. Stage 3 was split: tax and invoices (G-05) follow
  as 3b once the owner answers O-3 (who issues invoices).
  - **Business verification (DEC-17).** Partner staff open `/partner` (link "Business verification") to enter the
    legal name, business type, PAN, GST registration or a not-registered declaration, GST state code, address and
    phone; add a payout bank account (IFSC, number typed twice; only the last four digits are shown back); and
    upload PAN, GST certificate, address proof and bank proof (PDF, PNG or JPEG up to 3 MB; type checked from the
    file's bytes). PAN, GSTIN (with its check character, PAN and state code) and IFSC are validated.
  - **Partner verification (DEC-17).** City operators open `/partner-review` (link "Partner verification"): accept or
    reject each document, then verify identity, tax, address and bank; each needs its accepted document, a bank needs
    proof uploaded after the account was added, rejections need a reason, and a reviewer cannot be part of the
    business. Editing a part sends it back for review. Businesses approved before 0.12.0 are listed as "Approved
    before verification".
  - **Approval gate (DEC-17).** The first seller or provider approval that makes a business visible now fails until
    all four parts are verified. Joining an already approved business is unchanged.
  - **Payout hold (DEC-18).** After a bank account is added or replaced, product settlements, service payouts and
    legacy payouts are refused until the new account is verified.
- Migration 012 (additive). Documents live in `STATE_DIRECTORY/documents` (`/var/lib/getitall/documents`).
- Tests: 50 (47 existing pass; review fixes: accepted documents no longer count toward the 20-document limit, and re-uploading a damaged file repairs it; ledger and backup now expect 12 migrations; three approval tests now verify the
  business first, using `partner-support.test.mjs`; 3 new in `partners.test.mjs`).
- Verified: full suite; browser smoke (save profile, upload a PDF, operator accepts it and verifies identity); one
  database 0.12.0 → 0.11.0 → 0.12.0 keeps the bank account, its hold and a change made by the older release.
- Not verified: Ubuntu install; phone layout; the `documents/` folder is not yet included in database snapshots.
- Next: Stage 3b (GST lines per order line, invoices, credit notes, payout statements) after O-3; then inventory
  locations (G-13).

## [0.11.0] · 2026-12-06 · Agent: Claude
- Stage 2b · Fulfilment and availability (MW-3). Gaps: G-03 further closed, G-04 closed for customers.
  - **Product fulfilment (DEC-14).** Each paid order gets promise times (accept by, dispatch by) fixed at payment.
    Distributors can **Accept order** and **Mark packed**; shipping counts as acceptance; delivery takes optional
    proof. Order pages show the fulfilment panel with late flags; status now reads awaiting acceptance → accepted →
    packed → shipped → delivered.
  - **Service levels (DEC-14).** New "Service levels" section in Platform settings, per city: accept minutes,
    dispatch hours, assign lead minutes, arrival grace minutes. Defaults 120 / 24 / 120 / 15.
  - **Control tower (DEC-14).** `/operations` for city operators: orders not accepted or not dispatched in time,
    visits with no professional, not arrived, or overrunning, worst first with the next action.
  - **Availability windows (DEC-15).** Providers publish working windows in the service workspace; customers browse
    packages and choose a start time; the appointment is created when they book. Single slots still work.
  - **Visit records (DEC-16).** Each visit of a booking keeps its professional, times and outcome; late arrivals are
    flagged; booking pages list visits.
- Migration 011 (additive). Tests: 46 (43 existing still pass; ledger and backup now expect 11 migrations; the
  rollback-recovery order now reads "awaiting acceptance"; 3 new in `fulfilment.test.mjs`).
- Verified: full suite on Node 24.22.3; browser smoke (package page → booking; control tower); one database 0.11.0 →
  rollback to 0.10.1 (ship, assign, accept) → 0.11.0: fulfilment shows shipped and the visit shows accepted.
- Not verified: Ubuntu install; phone layout; mobile app still books single slots (by design, DEC-15).
- Next: Stage 3 (partners self-onboarding with KYC and bank, GST lines, invoices, payout statements).

## [0.10.1] · 2026-12-05 · Agent: Claude
- Fix: browser sign-in through the SSH tunnel failed with "Open the loopback sandbox directly or through its SSH
  tunnel." Pages sent `Referrer-Policy: no-referrer`, so browsers posted forms with `Origin: null`, which the
  loopback origin check rightly refuses. Pages now send `same-origin` (still nothing to other sites). The origin check
  is unchanged.
- Verified: headless Chromium sign-in form before (refused, `Origin: null`) and after (dashboard chooser); new test in
  `app.test.mjs`; full suite.
- Not verified: on the owner's Windows browser.

## [0.10.0] · 2026-12-05 · Agent: Claude
- Stage 2a · Suppliers, search and platform settings (MW-2). Blueprint approved and added as `docs/BLUEPRINT.md`;
  owner decision O-8 closed. Gaps: G-12 partly closed.
  - **Suppliers (DEC-10).** New supplier role. Supplier staff open `/supplier` to create products and SKUs, authorise
    or revoke distributors, and see every distributor offer of each SKU with city, price, stock and units sold.
    Demo: Brightlite Lighting (supplier, Sunil) with an LED bulb in two colours.
  - **Several distributors per SKU (DEC-11).** Authorised distributors see "Supplier products available to offer" in
    the product workspace and offer a SKU at their own price and stock (`offer_sku`). One offer per distributor per
    city; revoking stops new offers. Customers see "Also sold by" on the product page (and `alsoSoldBy` in the API).
    Variant links now stay within one distributor.
  - Approving a service professional now also approves their organisation (as seller approval already did), so a
    service business created in settings becomes bookable.
  - **Search (DEC-13).** `?q=` on `/products` and `/services` (web and API): every word must match the name,
    description, brand or category.
  - **Platform settings (DEC-12).** `/settings` for platform admins (demo: Aarav): add people and organisations with
    capabilities, give and revoke roles (customer, distributor, provider, operator, finance, supplier, platform admin),
    add, activate and deactivate categories. Each change is idempotent and audited; distributor and provider roles open
    a draft application that the city operator still approves. Links appear on the dashboard chooser and workspace;
    supplier-only people land on `/supplier`.
- Migration 010 (additive: new tables, indexes and triggers; `sku_offer` untouched). Tests: 42 (38
  existing still pass, ledger and backup receipt expectations moved to 10 migrations; 4 new in `marketplace.test.mjs`).
- Verified: full suite on Node 24.22.3; on one database, 0.10.0 (two distributors offering one SKU) → rollback to
  0.9.0 with catalogue writes → 0.10.0 again: offers, "Also sold by" and search intact. After such a rollback 0.9.0
  gives distributor listings a default product of their own; 0.10.0 archives those at its next start.
- Not verified: the Ubuntu install itself; phone rendering of the new screens; search speed beyond pilot data.
- Next: Stage 2b (0.11.0): fulfilment and visit records own status (G-03), availability table (G-04).

## [0.9.0] · 2026-12-05 · Agent: Claude
- Stage 1 · Commerce foundation (MW-1). Gaps: G-01, G-02, G-09, G-10, G-11 closed; G-03 partly closed.
  - **Catalogue (DEC-7).** Category tree for products and services; product masters with brand; SKUs (variants) with
    code and up to three options; city offers. Sellers can create a product and publish variants from the product
    workspace; `list_product` still works and now takes a category. Browse pages filter by category, listings show
    the category path and links to sibling variants. `GET /api/v1/categories`.
  - **Configurable commission (DEC-5).** Finance proposes rules by kind, city, seller and category; a second finance
    person approves (retiring a rule also needs a second person); the most specific rule wins; sellers see SKU offers
    only in cities where they hold the seller role; each line, booking and sale keeps the rate it was sold at. New
    page `/commission` (linked from the finance workspace). Defaults reproduce the 0.8.0 10%.
  - **Payments separated (DEC-6).** Every charge and every booking extra is a payment with its own state machine and
    append-only events, including late captures and partial refunds. Order, fulfilment, booking and visit statuses
    are shown separately on detail pages and in the API (`status`, `payments`).
  - **Migration ledger (DEC-4).** `migrate.mjs` applies `db/007+` in order with checksums. Migrations are additive so
    an automatic rollback to 0.8.0 still runs; rows 0.8.0 writes after a rollback are backfilled, and payments it
    left behind are reconciled, at the next start.
  - **Governance (DEC-1).** `AGENTS.md`, `CLAUDE.md`, this changelog, `docs/DECISIONS.md`, `docs/GAP_REGISTER.md`,
    `docs/ARCHITECTURE.md`, PR template, `ops/release-check.mjs` in CI. `ops/package.sh` ships every runtime module.
- Migrations 007–009. Tests: 38 (the 28 existing ones still pass; 10 new in `commerce.test.mjs` and `release-check.test.mjs`).
- Backup receipts also count payments and the last applied migration.
- Verified: full suite on Node 24.22.3 (three consecutive green runs); forward to 0.9.0, rollback to 0.8.0 with writes, forward again on one database.
- Not verified: the Ubuntu install itself (run the update commands in `AGENTS.md` §5); browser rendering of the new
  forms on a phone; screen reader pass.
- Owner decisions still open: O-1 … O-7 in `docs/GAP_REGISTER.md`.
- Next: Stage 2 (fulfilment and visit records own their state, service availability table, search).
