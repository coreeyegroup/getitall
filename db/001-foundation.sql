CREATE TABLE city (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, zone TEXT NOT NULL, country TEXT NOT NULL,
  currency TEXT NOT NULL, locale TEXT NOT NULL, timezone TEXT NOT NULL, enabled INTEGER NOT NULL CHECK (enabled IN (0,1))
) STRICT;
CREATE TABLE organization (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, approved INTEGER NOT NULL CHECK (approved IN (0,1))
) STRICT;
CREATE TABLE actor (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
CREATE TABLE grant_scope (
  actor_id TEXT REFERENCES actor(id), role TEXT CHECK (role IN ('customer','seller','provider','operator','finance')),
  city_id TEXT REFERENCES city(id), org_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (actor_id, role, city_id, org_id)
) STRICT;
CREATE TABLE session (
  digest TEXT PRIMARY KEY, actor_id TEXT NOT NULL REFERENCES actor(id),
  csrf TEXT NOT NULL, expires INTEGER NOT NULL
) STRICT;
CREATE TABLE listing (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('product','service')),
  city_id TEXT NOT NULL REFERENCES city(id), org_id TEXT NOT NULL REFERENCES organization(id),
  name TEXT NOT NULL, description TEXT NOT NULL, price INTEGER NOT NULL CHECK (price BETWEEN 1 AND 100000000),
  units INTEGER NOT NULL CHECK (units >= 0), published INTEGER NOT NULL CHECK (published IN (0,1)),
  slot_start TEXT, slot_end TEXT,
  CHECK ((kind = 'product' AND slot_start IS NULL AND slot_end IS NULL)
    OR (kind = 'service' AND slot_start IS NOT NULL AND slot_end IS NOT NULL AND slot_end > slot_start))
) STRICT;
CREATE TABLE sale (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES actor(id),
  listing_id TEXT NOT NULL REFERENCES listing(id), city_id TEXT NOT NULL REFERENCES city(id),
  org_id TEXT NOT NULL REFERENCES organization(id), kind TEXT NOT NULL CHECK (kind IN ('product','service')),
  description TEXT NOT NULL, zone TEXT NOT NULL, currency TEXT NOT NULL,
  slot_start TEXT, slot_end TEXT, amount INTEGER NOT NULL CHECK (amount > 0),
  fee INTEGER NOT NULL CHECK (fee >= 0 AND fee < amount),
  request_key TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN (
    'paid','packed','shipped','assigned','accepted','arrived','completed','refund_requested','refunded','paid_out','reconciled'
  )),
  assignee TEXT REFERENCES actor(id), completion_note TEXT,
  UNIQUE (customer_id, request_key)
) STRICT;
CREATE INDEX sales_city_org ON sale(city_id, org_id, kind);
CREATE INDEX sales_assignee_slot ON sale(assignee, slot_start, slot_end);
CREATE TABLE audit (
  id INTEGER PRIMARY KEY, sale_id TEXT REFERENCES sale(id), city_id TEXT NOT NULL REFERENCES city(id),
  actor_id TEXT NOT NULL REFERENCES actor(id), action TEXT NOT NULL, detail TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE INDEX audit_sale ON audit(sale_id, id);
CREATE TABLE journal (
  sale_id TEXT REFERENCES sale(id), action TEXT CHECK (action IN ('capture','earn','refund','payout')),
  debit TEXT NOT NULL, credit TEXT NOT NULL CHECK (credit <> debit),
  minor INTEGER NOT NULL CHECK (minor > 0), line INTEGER NOT NULL,
  PRIMARY KEY (sale_id, action, line)
) STRICT;
CREATE TABLE sandbox_report (
  sale_id TEXT PRIMARY KEY REFERENCES sale(id), provider_ref TEXT NOT NULL UNIQUE,
  amount INTEGER NOT NULL CHECK (amount > 0), recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
