-- 015 · Provider-neutral payments (stage 4, G-07, DEC-23 to DEC-25). Rollback-safe (DEC-4): new tables, indexes and
-- triggers only. payment, payment_event and the pilots' journals stay the money record every release reads; these
-- tables add which provider carried each payment, how settlement is split, and what each provider reported.
-- Sandbox only: no live keys, no network calls. Provider shapes are modelled on public documentation.

-- Which providers serve a city and/or category, in order: the first is primary, the rest are failover. Versioned and
-- append-only: the newest row for a scope wins; active=0 withdraws a scope. '' means "any".
CREATE TABLE payment_route (
  id INTEGER PRIMARY KEY, city_id TEXT NOT NULL DEFAULT '', category_id TEXT NOT NULL DEFAULT '',
  providers TEXT NOT NULL CHECK (json_valid(providers) AND json_array_length(providers) BETWEEN 1 AND 6),
  split_mode TEXT NOT NULL CHECK (split_mode IN ('after_delivery','on_capture')),
  active INTEGER NOT NULL CHECK (active IN (0,1)),
  note TEXT NOT NULL DEFAULT '', set_by TEXT REFERENCES actor(id), set_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX payment_route_scope ON payment_route(city_id, category_id, id);
CREATE TRIGGER payment_route_no_update BEFORE UPDATE ON payment_route
BEGIN SELECT RAISE(ABORT,'Payment routes are versioned; add a new row'); END;
CREATE TRIGGER payment_route_no_delete BEFORE DELETE ON payment_route
BEGIN SELECT RAISE(ABORT,'Payment routes are versioned; add a new row'); END;

-- Sandbox only: how each provider behaves when asked to create a payment (to rehearse failover and unknown outcomes).
CREATE TABLE gateway_health (
  provider TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('up','down','timeout')),
  set_by TEXT REFERENCES actor(id), set_ms INTEGER NOT NULL
) STRICT;

-- Each try to create a payment at a provider. created: the provider holds an order for it; failed: the provider
-- definitely refused (safe to fail over); unknown: no answer (never fail over until resolved); captured: money
-- arrived; abandoned: superseded after a definite failure was resolved.
CREATE TABLE payment_attempt (
  id TEXT PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES payment(id), seq INTEGER NOT NULL CHECK (seq >= 1),
  provider TEXT NOT NULL, route_id INTEGER REFERENCES payment_route(id),
  state TEXT NOT NULL CHECK (state IN ('created','failed','unknown','captured','abandoned')),
  provider_ref TEXT, reason TEXT NOT NULL DEFAULT '', created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL,
  UNIQUE (payment_id, seq)
) STRICT;
CREATE UNIQUE INDEX payment_attempt_ref ON payment_attempt(provider, provider_ref) WHERE provider_ref IS NOT NULL;

-- Every verified provider notification, once (provider + event id). Duplicates are acknowledged and ignored.
CREATE TABLE payment_webhook (
  provider TEXT NOT NULL, event_id TEXT NOT NULL, type TEXT NOT NULL, provider_ref TEXT, amount INTEGER,
  outcome TEXT NOT NULL, body_sha256 TEXT NOT NULL, received_ms INTEGER NOT NULL,
  PRIMARY KEY (provider, event_id)
) STRICT;
CREATE TRIGGER payment_webhook_no_update BEFORE UPDATE ON payment_webhook
BEGIN SELECT RAISE(ABORT,'Webhook records are append-only'); END;
CREATE TRIGGER payment_webhook_no_delete BEFORE DELETE ON payment_webhook
BEGIN SELECT RAISE(ABORT,'Webhook records are append-only'); END;

-- What the provider is told to pay the partner for one order or booking (split settlement), with the statutory
-- amounts kept back. on_hold: created at capture and held; released: paid out after maker-checker approval;
-- cancelled: the payment was refunded before release.
CREATE TABLE settlement_instruction (
  id TEXT PRIMARY KEY, subject_kind TEXT NOT NULL CHECK (subject_kind IN ('product_order','service_booking')),
  subject_id TEXT NOT NULL, provider TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('after_delivery','on_capture')),
  recipient TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount >= 0),
  tcs INTEGER NOT NULL DEFAULT 0, tds INTEGER NOT NULL DEFAULT 0, gst_9_5 INTEGER NOT NULL DEFAULT 0,
  reference TEXT, payload TEXT NOT NULL CHECK (json_valid(payload)),
  state TEXT NOT NULL CHECK (state IN ('on_hold','released','cancelled')),
  created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL,
  UNIQUE (subject_kind, subject_id)
) STRICT;

-- A provider's daily settlement report as imported, and every difference found against our own records.
CREATE TABLE provider_report (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, report_date TEXT NOT NULL, imported_by TEXT REFERENCES actor(id),
  imported_ms INTEGER NOT NULL, lines INTEGER NOT NULL, fees INTEGER NOT NULL, fee_tax INTEGER NOT NULL,
  matched INTEGER NOT NULL, breaks INTEGER NOT NULL
) STRICT;
CREATE TABLE provider_report_line (
  report_id TEXT NOT NULL REFERENCES provider_report(id), line INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('capture','refund','transfer')), reference TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount >= 0), fee INTEGER NOT NULL DEFAULT 0, fee_tax INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (report_id, line)
) STRICT;
CREATE TABLE recon_break (
  id INTEGER PRIMARY KEY, report_id TEXT NOT NULL REFERENCES provider_report(id),
  kind TEXT NOT NULL CHECK (kind IN ('missing_at_provider','unexpected_at_provider','amount_mismatch')),
  entry TEXT NOT NULL, reference TEXT NOT NULL, expected INTEGER, reported INTEGER
) STRICT;
CREATE TRIGGER provider_report_line_no_change BEFORE UPDATE ON provider_report_line
BEGIN SELECT RAISE(ABORT,'Imported reports are never edited'); END;
CREATE TRIGGER provider_report_line_no_delete BEFORE DELETE ON provider_report_line
BEGIN SELECT RAISE(ABORT,'Imported reports are never edited'); END;
CREATE TRIGGER recon_break_no_change BEFORE UPDATE ON recon_break
BEGIN SELECT RAISE(ABORT,'Reconciliation results are never edited'); END;
CREATE TRIGGER recon_break_no_delete BEFORE DELETE ON recon_break
BEGIN SELECT RAISE(ABORT,'Reconciliation results are never edited'); END;

-- Every gateway decision and change, with who and why. Never edited or deleted.
CREATE TABLE gateway_event (
  id INTEGER PRIMARY KEY, actor_id TEXT REFERENCES actor(id), action TEXT NOT NULL, subject TEXT NOT NULL,
  detail TEXT NOT NULL CHECK (json_valid(detail)), created_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX gateway_event_subject ON gateway_event(subject, id);
CREATE TRIGGER gateway_event_no_update BEFORE UPDATE ON gateway_event
BEGIN SELECT RAISE(ABORT,'Gateway events are append-only'); END;
CREATE TRIGGER gateway_event_no_delete BEFORE DELETE ON gateway_event
BEGIN SELECT RAISE(ABORT,'Gateway events are append-only'); END;

CREATE TABLE gateway_command (
  actor_id TEXT NOT NULL REFERENCES actor(id), id TEXT NOT NULL, hash TEXT NOT NULL, location TEXT NOT NULL,
  PRIMARY KEY (actor_id, id)
) STRICT;
