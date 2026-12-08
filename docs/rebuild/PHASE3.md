# Build Phase 3: product commerce (cart, orders and checkout) · status

Phase 3 lets a customer or an institutional buyer find a product at their place, put products from several sellers
in one cart, pay through one of two gateways (or cash on delivery), and follow the order from the seller to their
door and back if they return it, with correct stock, a GST invoice and a credit note. The blueprint's exit gate: a
real-money test order goes from search to delivered to returned to refunded, with correct stock, invoice and credit
note. The owner asked on 8 Dec 2026 to build, merge and push it in versioned increments, as in Phase 2.

| Release | Scope | State |
|---|---|---|
| 0.26.0 | Stock locations, append-only stock ledger and levels, reservations, write-offs with a second person; shop search and product pages for a place; one cart per person and account, priced line by line, checked against stock and split by seller | Done |
| 0.27.0 | Checkout: orders split by seller, stock held while paying, two payment gateways (Razorpay, Cashfree) and a sandbox behind one adapter, cash on delivery, signed webhooks, payment ledger, expiry of unpaid checkouts | Next |
| 0.28.0 | Seller order flow (accept, pack, dispatch), courier adapter and tracking, GST invoices per seller, returns, refunds through the gateway (second person above a limit), credit notes, Phase 3 exit test | Planned |

## How the leaders do it, and what GETITALL takes

| Reference | What it does well | How | What GETITALL adopts, adapts or leaves out |
|---|---|---|---|
| Amazon / Flipkart marketplace | One cart, many sellers; the buyer sees who sells each line | The cart is priced per offer; checkout splits into one order per seller; the "buy box" picks the offer shown | Adopt: one order per seller from one payment; the offer shown first stays the existing setting `catalogue.offer_ranking` |
| Shopify | Inventory per location with an adjustment history; checkout reserves nothing until paid | Inventory levels per location and an append-only history of adjustments | Adapt: levels per location plus an append-only ledger; GETITALL holds stock while the customer pays (short expiry) because local stock is thin |
| Medusa / commercetools | Reservations as first-class records; stock channels per sales channel | Reservation items tied to a line, released on cancel | Adopt: reservations tied to a reference (checkout, then order), released on expiry or failure, consumed on dispatch |
| Razorpay / Cashfree | Orders created server-side; webhooks signed (HMAC-SHA256 of the raw body); event IDs for idempotency | Razorpay `X-Razorpay-Signature` (hex) with the webhook secret; Cashfree `x-webhook-signature` (base64) over timestamp + raw body with the client secret | Adopt in 0.27.0: both behind one adapter, raw-body verification, events stored once, amounts matched against our record |
| Shiprocket / Delhivery | One courier API over many carriers; tracking events | Book shipment, AWB, tracking webhooks | Adapt in 0.28.0: courier adapter with a manual courier (seller enters the AWB) first, aggregator behind the same contract later |

Evidence: vendor documentation (Razorpay webhook validation, Cashfree signature verification, read 8 Dec 2026) and
the published data models of Shopify, Medusa and commercetools; the marketplace behaviour is observed behaviour.

**The unseen core.** What decides whether a buyer gets the outcome is not the cart screen but three promises the
customer never sees: the price they pay is the one the resolver gives at that moment (never a client value), the
stock they pay for is held for them, and the money can always be traced line by line to an order, invoice, refund
and credit note. Each 0.2x release keeps those three in code and tests; everything else is a setting.

## 0.26.0 deliverables

| Deliverable | State | Where |
|---|---|---|
| Stock locations (warehouse, dark store, shop, partner store, supplier) of GETITALL or a partner; a location serves its place and every place below it, plus listed extra places; priority among equals | Done | migration 008, `inventory/inventory.service.ts`, console Stock |
| Append-only stock ledger (receive, adjust, write-off, reserve, release, dispatch, return) with the level after each movement; levels can never go negative or reserve more than is on hand | Done (database checks and trigger) | same |
| Write-offs and downward corrections above `inventory.write_off_approval_units` (50) wait for a second person | Done | Approvals `inventory.adjust` |
| Partner staff (owner, catalogue manager, accounts) keep stock at their own partner's locations only | Done | same |
| Reservations by reference, nearest location first (several when one is not enough), with expiry; release, keep, dispatch, restock; expired holds released | Done (used by checkout from 0.27.0) | same |
| Untracked stock: a seller with no stock record at the place still sells while `inventory.untracked_sells` is on (per place) | Done | `settings/registry.ts` |
| Shop search (every word must match name, code, brand or category) and product pages for a place (area or pincode): only what sells there, retail price from the resolver, seller, stock | Done (public `GET /shop/search`, `GET /shop/items/{id}`) | `cart/shop.service.ts`, console Shop |
| Cart: one open cart per person and per account they buy for (buyer or admin of it); delivery area by pincode; lines of variants and packs; every line priced by the resolver and checked against the seller's stock; grouped by seller with totals and GST; every problem listed; `cart.max_lines` (100); `cart.unified_multi_seller` honoured | Done | `cart/cart.service.ts`, console Shop |
| Role `stock_controller`; permissions `inventory:read`, `inventory:manage` | Done | migration 008 |

Not in 0.26.0 (kept open, no capability removed): services in the cart (booked with a time slot in Phase 4), stock
transfers between locations (receive and write-off cover them for now), partner staff picking items without
`catalogue:read`, a search index (PostgreSQL word matching serves the pilot).
