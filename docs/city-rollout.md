# Phase 5 dashboards and city rollout

Release 0.6.0 connects the existing product and service workflows to four private dashboards. The public site serves browsing. Use the existing private sandbox access code over the SSH tunnel for dashboards, approvals, orders, bookings and simulated payments. The Phase 4 mobile app can use the updated backend.

## Open the four dashboards

From your workstation, keep the SSH tunnel running and open [the private sign-in](http://localhost:18981/sign-in).

| Dashboard | Sandbox account | Starting point and operation |
|---|---|---|
| Main Admin | Ishan · Bengaluru Operations, Riya · Mysuru Operations | Review scoped product and service queues, exceptions, and partner applications. Open an order to simulate payment or a service booking to dispatch. Riya manages the rollout checklist and intake. |
| Main Admin · specialist permissions | Kavya · Mysuru rollout approver, Kiran and Nikhil · Finance, Leela or Hari · Safety | Kavya approves city rollout requests. Finance handles settlement and refunds. Safety reviewers open restricted service cases. The city role alone does not grant finance or safety authority. |
| Product Distributor | Meera · Cedar Supply, Ravi · West Market Supply | Review scoped inventory, product orders and returns. Open **Manage listings, stock and fulfillment** for changes, or open the order for shipment and delivery. Ravi has Mysuru inventory. |
| Service Provider | Neha or Maya · Bengaluru, Sana · Mysuru applicant | Review assigned visits and upcoming slots. Open **Manage provider profile and availability** to submit qualifications, create a package, or publish a time after approval. Open an assigned visit to act on it. |
| Customer Dashboard | Asha or Dev | Shop, open the cart, book services, and see your own orders and bookings. Open a record for tracking, exceptions, returns or support. |

Sign-in opens your dashboard automatically. When an account has more than one dashboard role, the selector shows the roles granted to that account. The city filter follows the current account scope. Counts describe the visible queue, with a maximum of 60 current records per category in a view.

## Rehearse the Mysuru rollout

1. **Configure.** As Riya, open Main Admin → Mysuru rollout. Enter the coverage zone, enabled categories, support owner, support hours and a short reference identifying your synthetic preflight. Default zone is Vijayanagar. Saving creates a new policy version. Change settings while the city is closed or paused.
2. **Prepare supply.** As Ravi, publish or replenish available Mysuru stock. For services, sign in as Sana and submit a provider profile. Riya approves it through Service Operations. Sana creates a Mysuru package and publishes future slots. Leave one additional bookable slot and one stocked unit available for the wider-intake readiness check.
3. **Start invite-only intake.** Sign in as Riya and select **Request invite-only intake** after the checklist is ready. Sign in as Kavya and approve it. Asha is invited initially. Dev has Mysuru customer scope and is denied during invite-only intake unless Riya explicitly adds him to the cohort. Public catalog visibility follows the city and category settings.
4. **Rehearse each enabled category.** As Asha, complete a Mysuru product order and a service appointment if both are enabled. Riya simulates payment and performs dispatch. Ravi delivers the product. Sana completes the visit. Kiran prepares payouts, Nikhil approves, and finance reconciles both reports. Opening wider intake requires completed and reconciled transactions created during the invitation period for the current policy version. See [product operations](product-pilot.md) and [service operations](service-pilot.md) for the detailed handoffs.
5. **Widen or pause.** Riya records the completed rehearsal and requests wider sandbox intake. Kavya approves. To stop new orders and bookings, Riya selects **Pause intake** and records why. Operators, providers, distributors and finance can continue work on existing records.

When product or service intake is disabled for a policy, customers cannot create records in that category through the browser or API. Support hours are displayed in the operating policy and serve as a staffing check. They do not set appointment schedules. Resuming after a pause starts again with independent approval of invite-only intake.

## Release and recovery

**Ubuntu update**

```bash
cd ~/getitall &&
bash ./getitall update &&
systemctl is-active getitall.service &&
curl --noproxy '*' -fsS http://127.0.0.1:18981/health &&
printf '\n' &&
curl --noproxy '*' -fsS -o /dev/null -w 'Public shop: %{http_code}\n' https://getitall.in/products
```

Expect `active`, health version `0.6.0`, and public shop HTTP 200. The Caddy allowlist continues to serve public catalog pages. Reach the dashboards through the SSH tunnel.

```bash
ssh -N -L 18981:127.0.0.1:18981 coreeye@core-node
```

The migration adds rollout tables and database guards. Previously opened Mysuru databases keep their current sandbox intake mode on upgrade. Future changes to that mode use the admin controls. If the deployment falls back to Phase 4, database guards preserve city restrictions and in-flight records. Resume Phase 5 to manage the rollout and read its history. Restore backups into an isolated sandbox before moving data to any active service.

**Verification**

```bash
node --test
node ops/rollout-load.mjs 40
```

The load command uses a temporary database and loopback server. It submits 40 simultaneous Mysuru product holds for two units and 40 simultaneous requests for one appointment. Expected reservations are exactly two product holds and one service hold. The output includes rejection counts and local p95 latency. Use these as sandbox capacity checks and remeasure with real traffic and the intended deployment before production launch.

The distributor inventory view follows the location-based separation described in [Shopify Locations](https://help.shopify.com/en/manual/inventory-and-locations/locations). The provider visit queue follows the resource-and-booking separation in [Microsoft Field Service](https://learn.microsoft.com/en-us/dynamics365/field-service/work-with-schedule-board). Finance keeps independent permissions, consistent with the separation documented in [Stripe Connect platform controls](https://docs.stripe.com/connect/platform-controls-for-stripe-dashboard-accounts).

This release implements the staged rollout in a sandbox. Opening a live second city, staffing support and safety response, connecting payment and logistics providers, and measuring production capacity require separate operational evidence and approval.
