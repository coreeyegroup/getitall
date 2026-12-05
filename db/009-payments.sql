-- 009 · Payments as their own aggregate (DEC-6). An order or booking keeps its own lifecycle; each payment keeps a
-- separate state machine (payments.mjs) and an append-only event trail. Rollback-safe (DEC-4).
CREATE TABLE payment (
  id TEXT PRIMARY KEY,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('product_order','service_booking','sale')),
  subject_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (length(purpose) BETWEEN 1 AND 80),
  city_id TEXT NOT NULL REFERENCES city(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL,
  provider TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('initiated','captured','failed','voided','partially_refunded','refunded')),
  captured INTEGER NOT NULL DEFAULT 0 CHECK (captured BETWEEN 0 AND amount),
  refunded INTEGER NOT NULL DEFAULT 0 CHECK (refunded BETWEEN 0 AND captured),
  created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL,
  UNIQUE (subject_kind, subject_id, purpose)
) STRICT;
CREATE INDEX payment_city_state ON payment(city_id, state);

CREATE TABLE payment_event (
  id INTEGER PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES payment(id),
  from_state TEXT, to_state TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount >= 0),
  reference TEXT, actor_id TEXT REFERENCES actor(id),
  source TEXT NOT NULL CHECK (source IN ('command','sweep','backfill')),
  created_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX payment_event_payment ON payment_event(payment_id, id);
CREATE TRIGGER payment_event_no_update BEFORE UPDATE ON payment_event
BEGIN SELECT RAISE(ABORT,'Payment events are append-only'); END;
CREATE TRIGGER payment_event_no_delete BEFORE DELETE ON payment_event
BEGIN SELECT RAISE(ABORT,'Payment events are append-only'); END;
CREATE TRIGGER payment_no_delete BEFORE DELETE ON payment
BEGIN SELECT RAISE(ABORT,'Payments are never deleted'); END;
