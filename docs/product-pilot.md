# Phase 2 product pilot

Release 0.3.0 adds a product workflow in the private sandbox. Public storefront routes serve the same catalog. Checkout, order management, operator workspaces and finance require sandbox sign-in over the SSH tunnel. Use synthetic profiles, tracking references and report entries.

## Pilot walkthrough

| Step | Actor and action | Expected result |
|---|---|---|
| Approve seller | Sign in as **Anika** → Workspace → Product workspace → submit a synthetic application. As **Ishan**, review and approve it. | Catalog and stock controls become available to Anika within the assigned city. |
| Publish and stock | As **Anika**, publish a product with price in paise and opening units. Use Inventory to set visibility, change price or adjust the available quantity. | The product appears in Bengaluru. A stock adjustment adds to or subtracts from currently available units. |
| Reserve | As **Asha**, add products from the same seller and city to the product cart. Review price and select the delivery zone. Reserve stock. | The order has a ten-minute hold and appears in the Product workspace. Cart prices are revalidated before reservation. |
| Capture | As **Ishan**, open the order and simulate a payment notification. To test failure, choose the failure action before the hold expires. | Capture confirms the order. Failure or cancellation releases stock. A delayed capture after release posts a simulated refund and opens an operations case. |
| Fulfill | As the seller who owns the order, record a shipment with a unique synthetic tracking reference. Confirm delivery. Repeat with smaller quantities to test split shipping. | Delivered units appear immediately in the buyer view. Payout stays unavailable until every unit is delivered. |
| Return | As **Asha**, request a return for delivered units on a selected line. Seller records whether to restock, mark damaged or decline. **Kiran** confirms the simulated refund for received items. | The customer sees line status. Restock occurs once on inspection. The refund reverses only the returned units in the journal. |
| Handle exception | As **Asha**, open a support case. As **Ishan**, resolve it with a note. | The order displays the open issue. Open cases and incomplete returns block payout preparation. |
| Pay and reconcile | As **Kiran**, prepare a payout. As **Nikhil**, approve it. In finance, enter the simulated reference, amount in paise, and currency. | Maker and approver are different accounts. A mismatch remains visible. A matching report closes the payout. Reversal reopens the matter for review. |

Use the finance report panel to type the reference and expected amount. Enter a different amount to exercise mismatch handling. After payout preparation, use a support case for new return issues. This pilot does not automate post-settlement recovery or chargebacks.

## Contracts and data

| Private route | Purpose |
|---|---|
| `GET /cart` | Current cart, quote fingerprint and total. |
| `GET /product-desk` | Role-scoped order, seller approval, stock and exception queue. |
| `GET /product-orders/:id` | Lines, shipments, returns, support and timeline. Finance sees journal and report comparisons. |
| `POST /product-action` | All write actions through scoped session and CSRF checks. JSON clients use the same paths with the `/api/v1` prefix and send `X-CSRF-Token`. |

Commands include `action` and a UUID `commandId`. Reuse the same ID and fields when retrying a write. Payment notifications also carry a separate UUID event reference, total in paise and currency. The pilot accepts notifications only through the city operator. This simulator is independent of the public storefront and has no payment provider credentials. Quotes and inventory are checked inside one database transaction. A worker tick and request-time checks release expired holds.

SQLite migration `db/002-product-pilot.sql` adds the product tables alongside the foundation schema. Existing Phase 1 transactions remain in Activity and retain their original workflows. Finance entries use integer paise, with the simulated commission rounded down on each unit. Payout approval writes the simulated transfer, and report comparison checks the declared reference and amount against the payout and ledger. Manual report inputs are test evidence for reconciliation behavior.

## Verification and Ubuntu update

Run `node --test` for product and service HTML flow, two-process stock contention, retries, least-privilege access, hold expiration, late capture, split shipments, line refunds, settlement approval, incorrect reports, reversal and isolated restore. Backups include product records. A restore clears sessions and can be opened as a separate sandbox for verification.

On `core-node`:

```bash
cd ~/getitall &&
bash ./getitall update &&
systemctl is-active getitall.service &&
curl --noproxy '*' -fsS http://127.0.0.1:18981/health &&
curl --noproxy '*' -fsS -o /dev/null -w 'Public shop: %{http_code}\n' https://getitall.in/products
```

Expect health version `0.3.0` and public shop HTTP `200`. The existing Caddy public allowlist remains suitable for this release. For the product workspace, run `ssh -N -L 18981:127.0.0.1:18981 coreeye@core-node` from your workstation and open `http://localhost:18981/product-desk` after signing in.

The release launcher can reopen the Phase 1 data file and Phase 1 can reopen the additive schema. In a rollback, Phase 2 product orders are retained in that database. Restore Phase 2 access to inspect or progress them; inventory held by those orders remains reserved until Phase 2 expiration handling resumes. Before a future public pilot open, approve vendor sandbox access for payments, carriers and independent settlement reports, qualify provider callbacks and test credentials, validate the deployment environment and rollback, and complete the commercial and customer-facing policy review. Real money, carrier services, payout recovery and public checkout are outside this sandbox release.
