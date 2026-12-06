-- 011 · Fulfilment records, visit records, provider availability windows and city service levels (DEC-14, DEC-15,
-- DEC-16). Rollback-safe (DEC-4): new tables, indexes and triggers only. Older releases never read them; rows an
-- older release changes after a rollback are brought up to date at the next start (fulfilment.backfill()).

-- Promise times per city. A missing row means the defaults in fulfilment.mjs (SERVICE_LEVEL_DEFAULTS).
CREATE TABLE city_service_level (
  city_id TEXT PRIMARY KEY REFERENCES city(id),
  accept_minutes INTEGER NOT NULL CHECK (accept_minutes BETWEEN 5 AND 1440),
  dispatch_hours INTEGER NOT NULL CHECK (dispatch_hours BETWEEN 1 AND 168),
  assign_lead_minutes INTEGER NOT NULL CHECK (assign_lead_minutes BETWEEN 15 AND 2880),
  arrival_grace_minutes INTEGER NOT NULL CHECK (arrival_grace_minutes BETWEEN 0 AND 120),
  changed_by TEXT NOT NULL REFERENCES actor(id), changed_ms INTEGER NOT NULL
) STRICT;

-- One fulfilment per paid product order: when it was paid, the promise times fixed at that moment, and the
-- distributor's acceptance and packing. Shipments and deliveries stay in product_shipment.
CREATE TABLE product_fulfilment (
  order_id TEXT PRIMARY KEY REFERENCES product_order(id),
  city_id TEXT NOT NULL REFERENCES city(id),
  paid_ms INTEGER NOT NULL, accept_by_ms INTEGER NOT NULL, dispatch_by_ms INTEGER NOT NULL,
  accepted_by TEXT REFERENCES actor(id), accepted_ms INTEGER,
  packed_by TEXT REFERENCES actor(id), packed_ms INTEGER,
  CHECK (accept_by_ms >= paid_ms AND dispatch_by_ms >= paid_ms)
) STRICT;
CREATE INDEX product_fulfilment_due ON product_fulfilment(city_id, dispatch_by_ms);
CREATE TRIGGER product_fulfilment_promise_fixed BEFORE UPDATE OF paid_ms, accept_by_ms, dispatch_by_ms, city_id ON product_fulfilment
BEGIN SELECT RAISE(ABORT,'Promise times are fixed when the order is paid'); END;

CREATE TABLE fulfilment_event (
  id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES product_order(id), actor_id TEXT REFERENCES actor(id),
  action TEXT NOT NULL, detail TEXT NOT NULL, created_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX fulfilment_event_order ON fulfilment_event(order_id, id);
CREATE TRIGGER fulfilment_event_no_update BEFORE UPDATE ON fulfilment_event
BEGIN SELECT RAISE(ABORT,'Fulfilment events are append-only'); END;
CREATE TRIGGER fulfilment_event_no_delete BEFORE DELETE ON fulfilment_event
BEGIN SELECT RAISE(ABORT,'Fulfilment events are append-only'); END;

-- One row per visit of a booking (a rework is a new visit). Keeps who was sent, when, and what happened, even after
-- the booking moves on. service_booking.state is kept in step for older releases.
CREATE TABLE service_visit (
  booking_id TEXT NOT NULL REFERENCES service_booking(id),
  visit INTEGER NOT NULL CHECK (visit > 0),
  provider_id TEXT REFERENCES actor(id),
  start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL CHECK (end_ms > start_ms),
  state TEXT NOT NULL CHECK (state IN ('unassigned','assigned','accepted','in_progress','done','no_show','cancelled')),
  assigned_ms INTEGER, accepted_ms INTEGER, arrived_ms INTEGER, finished_ms INTEGER,
  PRIMARY KEY (booking_id, visit)
) STRICT;
CREATE INDEX service_visit_due ON service_visit(state, start_ms);

-- A provider's open working window. Customers pick a time inside it; the appointment is created at booking time.
CREATE TABLE service_availability (
  id TEXT PRIMARY KEY, provider_id TEXT NOT NULL REFERENCES actor(id),
  city_id TEXT NOT NULL REFERENCES city(id), org_id TEXT NOT NULL REFERENCES organization(id),
  start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL CHECK (end_ms > start_ms AND end_ms - start_ms <= 86400000),
  state TEXT NOT NULL CHECK (state IN ('active','withdrawn')), created_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX service_availability_scope ON service_availability(city_id, org_id, state, end_ms);
CREATE TRIGGER service_availability_fixed BEFORE UPDATE OF provider_id, city_id, org_id, start_ms, end_ms ON service_availability
BEGIN SELECT RAISE(ABORT,'Withdraw the window and publish a new one instead'); END;
