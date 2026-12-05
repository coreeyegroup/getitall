# Phase 3 service pilot

Version 0.4.0 adds a service lifecycle to the private sandbox. The public site serves service listings. Customer transactions, provider operations, trust review and finance continue through the SSH tunnel. All shown accounts, evidence and money movements are synthetic.

## Walkthrough

| Step | Who and what to do | Expected result |
|---|---|---|
| Provider review | As **Arun**, open Workspace → Service workspace and submit a synthetic qualification. As **Ishan**, approve Arun in the Bengaluru queue. | Arun can create packages and publish his availability. |
| Publish availability | As **Neha** or an approved provider, create a package, then publish a start time in India local time. | Book Services lists a date and time. Conflicting periods for one provider are rejected. Seeded pilot slots are two and three days after migration. Publish fresh availability to repeat a rehearsal later. |
| Book | As **Asha**, choose a listing marked service pilot, confirm the service zone and hold the appointment. **Ishan** opens the booking and simulates payment. | The slot is reserved for ten minutes. Expiry and unpaid cancellation release it. A late payment is refunded in the simulator and recorded in support. |
| Move or dispatch | As **Asha**, choose a replacement time before the appointment starts. As **Ishan**, assign the selected provider or reassign to another available provider at the same time. | The old slot is released after the new one is secured. Provider acceptance is required after any change. |
| Perform visit | As **Neha** or **Maya**, accept and record arrival. Quote an extra if needed. As **Asha**, accept or decline that price. As **Ishan**, simulate payment only after acceptance. Complete with a synthetic note. | Unresolved extras block completion. The completion note is available to its author and to authorized trust review when there is a safety case. |
| Escalate | Customer or assigned provider opens a safety incident. **Leela** reviews it in the Service workspace. | The booking is frozen while safety review is open. Only the reporter and trust can see the incident note. |
| Handle failed work | As **Ishan**, record an absent party after the appointment ends. For rework, the customer chooses a new slot and operations schedules it. Alternatively, finance can record a full refund on a completed or missed service with a support record before payout starts. | The visit history preserves the previous slot. Rework uses the original payment. A refunded booking cannot pay out. |
| Settle | **Kiran** prepares and **Nikhil** approves the provider payout. Finance enters the simulated report reference, amount in paise and currency. | Open cases block payout approval. A mismatched report stays visible. A matching report reconciles it. A recorded reversal restores the provider payable and opens a support case. |

This pilot models one capacity unit per provider appointment. Reassignment preserves the time and uses another bookable provider slot in the same package. Customer reschedule and rework may pick another time within that package. Rework is confirmed by the customer for the current visit before dispatch can reserve the replacement.

## Contracts and controls

| Private route | Function |
|---|---|
| `GET /service-desk` | Scoped provider review, packages, slots and booking queues. |
| `GET /service-bookings/:id` | Appointment, allowed-role controls, timeline, cases, extras and financial history. |
| `POST /service-action` | Workspace commands. Use the `/api/v1` prefix for JSON and send session cookie and CSRF token. |

Commands require a UUID `commandId`. Retry with the same ID and payload. A simulated capture also has an independent payment-event UUID, amount in paise and currency. Slot changes, reservation release and state changes run inside SQLite transactions. The application checks overlap across private pilot bookings and legacy bookings. Provider authorization and safety holds are checked on every command.

Existing product and legacy service records remain accessible. Managed service slots are hidden from older releases. Migration `003-service-pilot.sql` is additive, and database guards protect shared capacity even if the previous release is restored. Pending service-pilot bookings are retained during a rollback. Restart Phase 3 to view, expire or continue them. Backups report service booking counts and restored copies clear sessions.

## Release checks

Run `node --test` for public discovery, hosted HTML form submission, held checkout, capacity and authorization races, rescheduling, safety access, consented extras, late capture, no-show, rework, refund, reporting and isolated restore.

On Ubuntu:

```bash
cd ~/getitall &&
bash ./getitall update &&
systemctl is-active getitall.service &&
curl --noproxy '*' -fsS http://127.0.0.1:18981/health &&
printf '\n' &&
curl --noproxy '*' -fsS -o /dev/null -w 'Public services: %{http_code}\n' https://getitall.in/services
```

Expect version `0.4.0` and HTTP 200 for the services catalog. Through the SSH tunnel, sign in and open `http://localhost:18981/service-desk`. The walkthrough and automated tests exercise the simulator. Live identity, provider verification, payments, actual field safety response, payout reports and production sign-off require separate approval and provider evidence before opening public bookings.
