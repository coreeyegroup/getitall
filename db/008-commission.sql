-- 008 · Configurable commission (DEC-5). Replaces the hard-coded 10% with governed rules.
-- Rates are integer basis points (1 bps = 0.01%); amounts stay integer minor units. Rollback-safe (DEC-4).
CREATE TABLE commission_rule (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('product','service')),
  city_id TEXT REFERENCES city(id),
  org_id TEXT REFERENCES organization(id),
  category_id TEXT REFERENCES category(id),
  rate_bps INTEGER NOT NULL CHECK (rate_bps BETWEEN 0 AND 5000),
  state TEXT NOT NULL CHECK (state IN ('proposed','active','retired','rejected')),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  proposed_by TEXT NOT NULL REFERENCES actor(id), decided_by TEXT REFERENCES actor(id),
  proposed_ms INTEGER NOT NULL, decided_ms INTEGER,
  -- Retiring an active rule is also maker-checker: one person requests, a different one confirms.
  retire_requested_by TEXT REFERENCES actor(id), retire_reason TEXT,
  CHECK (state = 'proposed' OR decided_by IS NOT NULL),
  CHECK (retire_requested_by IS NULL OR (state = 'active' AND length(retire_reason) BETWEEN 3 AND 200)),
  CHECK (decided_by IS NULL OR decided_by <> proposed_by)
) STRICT;
CREATE UNIQUE INDEX commission_rule_one_active ON commission_rule(kind, ifnull(city_id,''), ifnull(org_id,''), ifnull(category_id,''))
  WHERE state='active';
CREATE TRIGGER commission_rule_terms_fixed BEFORE UPDATE OF id, kind, city_id, org_id, category_id, rate_bps, proposed_by ON commission_rule
BEGIN SELECT RAISE(ABORT,'Commission terms are fixed; propose a new rule instead'); END;
CREATE TRIGGER commission_rule_no_delete BEFORE DELETE ON commission_rule
BEGIN SELECT RAISE(ABORT,'Commission rules are retired, never deleted'); END;

CREATE TABLE commission_event (
  id INTEGER PRIMARY KEY, rule_id TEXT NOT NULL REFERENCES commission_rule(id),
  actor_id TEXT NOT NULL REFERENCES actor(id), action TEXT NOT NULL,
  before_state TEXT, after_state TEXT NOT NULL, detail TEXT NOT NULL, created_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER commission_event_no_update BEFORE UPDATE ON commission_event
BEGIN SELECT RAISE(ABORT,'Commission audit is append-only'); END;
CREATE TRIGGER commission_event_no_delete BEFORE DELETE ON commission_event
BEGIN SELECT RAISE(ABORT,'Commission audit is append-only'); END;

CREATE TABLE commission_command (
  actor_id TEXT NOT NULL REFERENCES actor(id), id TEXT NOT NULL, hash TEXT NOT NULL, location TEXT NOT NULL,
  PRIMARY KEY (actor_id, id)
) STRICT;

-- The rate applied to each order line, booking or legacy sale, fixed when the customer commits.
CREATE TABLE commission_snapshot (
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('product_line','service_booking','sale')),
  subject_id TEXT NOT NULL,
  rule_id TEXT NOT NULL REFERENCES commission_rule(id),
  rate_bps INTEGER NOT NULL CHECK (rate_bps BETWEEN 0 AND 5000),
  PRIMARY KEY (subject_kind, subject_id)
) STRICT;
CREATE TRIGGER commission_snapshot_fixed BEFORE UPDATE ON commission_snapshot
BEGIN SELECT RAISE(ABORT,'Commission snapshots are fixed once taken'); END;

-- The 0.8.0 behaviour (10% on products and services) becomes the two default rules.
INSERT INTO commission_rule VALUES
  ('default-product','product',NULL,NULL,NULL,1000,'active','Default carried over from release 0.8.0','finance','finance-review',0,0,NULL,NULL),
  ('default-service','service',NULL,NULL,NULL,1000,'active','Default carried over from release 0.8.0','finance','finance-review',0,0,NULL,NULL);
INSERT INTO commission_event(rule_id,actor_id,action,before_state,after_state,detail,created_ms) VALUES
  ('default-product','finance','seeded',NULL,'active','{"rate_bps":1000}',0),
  ('default-service','finance','seeded',NULL,'active','{"rate_bps":1000}',0);
