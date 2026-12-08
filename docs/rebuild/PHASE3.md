# Build Phase 3: product commerce (cart, orders and checkout) · status

Phase 3 lets a customer or an institutional buyer find a product at their place, put products from several sellers
in one cart, pay through one of two gateways (or cash on delivery), and follow the order from the seller to their
door and back if they return it, with correct stock, a GST invoice and a credit note. The blueprint's exit gate: a
real-money test order goes from search to delivered to returned to refunded, with correct stock, invoice and credit
note. The owner asked on 8 Dec 2026 to build, merge and push it in versioned increments, as in Phase 2.

| Release | Scope | State |
|---|---|---|
| 0.26.0 | Stock locations, append-only stock ledger and levels, reservations, write-offs with a second person; shop search and product pages for a place; one cart per person and account, priced line by line, checked against stock and split by seller | Done |
| 0.27.0 | Checkout: orders split by seller, stock held while paying, two payment gateways (Razorpay, Cashfree) and a sandbox behind one adapter, cash on delivery, signed webhooks, payment ledger, expiry of unpaid checkouts | Done |
| 0.28.0 | Seller order flow (accept, reject, pack, dispatch), courier adapter and tracking, GST invoices per seller, returns, refunds through the gateway or bank transfer (second person above a limit), credit notes, Phase 3 exit test | Done (exit test in code; the real-money run waits for live gateway keys) |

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

## Exit gate

The blueprint's gate is a real-money order from search to delivered to returned to refunded with correct stock,
invoice and credit note. `apps/api/src/phase3.spec.ts` runs exactly that path through the HTTP API on every change
(sandbox gateway and courier), plus rejection, cancellation, cash on delivery, return-to-seller and the second-person
refund. The same path with real money needs the owner's live Razorpay or Cashfree keys on the server, one low-value
order paid with a real card or UPI, and its refund seen in the gateway dashboard: owner steps in the release notes.

## 0.28.0 deliverables

| Deliverable | State | Where |
|---|---|---|
| Seller order flow: accept (placed), reject with a reason (placed, accepted or packed: stock released, money paid online refunded automatically), pack (accepted), dispatch (packed); by the selling partner's owner, catalogue manager or accounts staff, or staff with `orders:manage` over the place; another seller gets 404 | Done | migration 010, `fulfilment/fulfilment.service.ts`, console Orders |
| Courier adapter: manual (courier name, AWB, https tracking link; an AWB is used once per courier) and sandbox (off production); aggregator later on the same contract | Done | `fulfilment/couriers.ts` |
| Tracking history (booked, in transit, out for delivery, delivered, failed, returned to seller); delivery records cash on delivery as collected; returned to seller restocks, issues a credit note and refunds | Done | same |
| GST tax invoice at dispatch, in the same transaction: series per seller and financial year (`GI/26/1`, `P1001/26/1`), at most 16 characters, CGST and SGST inside a state, IGST across states, seller GSTIN for the dispatch state, buyer GSTIN from the account's site, place of supply; never edited (database trigger); printable page | Done | `invoicing/invoicing.service.ts`, console Invoice |
| Returns: the buyer asks within each line's return days while `returns.open` is on (part of a line too); seller or staff approve or reject, then receive (restocked to the location it left from, or not sellable); credit note against the invoice; the order is marked returned when every unit is back | Done | `fulfilment` |
| Refunds: capped at money received; gateway refunds queued, claimed before sending, finished by the gateway's answer or its signed webhook (`refund.processed`, Cashfree refund status), unclear answers left for a person; cash-on-delivery refunds by bank transfer with its reference; second person above `payments.refund_approval_paise` for returns and late payments; failed refunds sent again; a checkout paid too late refunded by finance | Done | `payments/payments.service.ts`, approvals `payments.refund` |
| Settings `payments.refund_approval_paise` (₹5,000), `invoices.getitall_legal_name`, `invoices.getitall_gstin` and `invoices.getitall_address` (per state), `returns.open`; permission `payments:refund` | Done | `settings/registry.ts`, migration 010 |
| Phase 3 exit test | Done | `phase3.spec.ts` |

Not in 0.28.0 (kept open): a courier aggregator (Shiprocket or Delhivery) and courier webhooks for tracking; return
pickups booked with a courier; e-invoicing (IRN) and e-way bills, needed once a seller's turnover or a consignment's
value crosses the GST thresholds; seller payouts and commission settlement (Phase 5); messages to the buyer at each
step (the notifications module carries them later); the gateways' payment windows on the customer website.

## 0.27.0 deliverables

| Deliverable | State | Where |
|---|---|---|
| Checkout of the caller's cart: one order per seller (OD-…) under one checkout and payment (CO-…); each line frozen with its resolver price, GST rate, HSN, seller list and return days | Done | migration 009, `orders/orders.service.ts`, console Checkout |
| Safe to repeat: the same idempotency key returns the same checkout; a cart changed since it was shown is refused (`cart_changed`) | Done | same |
| Ordering only where `feature.customer_ordering` is on at the place | Done (off by default; switch on per area at launch) | same |
| Stock held per order while paying (`checkout.payment_minutes`, 15) and kept from payment to dispatch; unpaid checkouts expire every minute (and before each checkout), cancelling the orders and releasing the stock | Done | same, `inventory` |
| A payment that arrives after expiry places the orders when the stock can be held again; otherwise the checkout is marked for refund | Done (refund itself in 0.28.0) | same |
| Two gateways behind one adapter: Razorpay (Orders API; webhook `X-Razorpay-Signature`, hex HMAC-SHA256 of the raw body with the webhook secret) and Cashfree (PG API 2023-08-01; `x-webhook-signature`, base64 HMAC-SHA256 of timestamp + raw body with the client secret); a sandbox for tests and staging that is refused on production | Done; keys in `platform.env` | `payments/gateways.ts` |
| Gateway per place (`payments.gateway`, sandbox) with a second gateway (`payments.gateway_fallback`, none) used when the first has no keys or does not answer | Done | `payments/payments.service.ts` |
| Webhooks read as raw bytes, signature checked first, each event stored once, amount and order matched against our record (a mismatch is recorded and changes nothing); the customer's return asks the gateway, never the browser | Done | same |
| Cash on delivery per place (`payments.cod_enabled`, off) up to `payments.cod_max_paise` (₹5,000) | Done | same |
| Append-only money ledger (captures; COD collections and refunds from 0.28.0); append-only order history | Done (database triggers) | migration 009 |
| Buyers see their orders (and their accounts'); seller staff see only their partner's orders; staff with `orders:read` see orders in their places; the buyer or staff cancel an unpaid or cash-on-delivery order before dispatch | Done | console Orders |
| Permissions `orders:read`, `orders:manage`, `payments:read` | Done | migration 009 |

Not in 0.27.0 (kept open): the Razorpay and Cashfree payment windows in the console (their scripts belong to the
customer website and apps; the API returns what they need in `paymentClient`, and a hosted payment link is an
option for the exit test), account buying rules (approval above an amount, budgets) and credit terms (Phase 5),
payment return URLs (to be read from the domain list per DEC-38 when the customer website takes payments).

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
