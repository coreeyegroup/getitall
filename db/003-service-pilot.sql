CREATE TABLE service_provider_review (
  actor_id TEXT NOT NULL REFERENCES actor(id), city_id TEXT NOT NULL REFERENCES city(id),
  org_id TEXT NOT NULL REFERENCES organization(id),
  state TEXT NOT NULL CHECK(state IN ('draft','submitted','approved','declined')), note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (actor_id,city_id,org_id)
) STRICT;
CREATE TABLE service_trust_scope (
  actor_id TEXT NOT NULL REFERENCES actor(id), city_id TEXT NOT NULL REFERENCES city(id),
  PRIMARY KEY (actor_id,city_id)
) STRICT;
INSERT INTO actor VALUES ('provider-backup','Maya · Service professional'), ('provider-applicant','Arun · Provider applicant'), ('trust','Leela · Safety reviewer');
INSERT INTO grant_scope VALUES ('provider-backup','provider','bengaluru','field'), ('provider-applicant','provider','bengaluru','field');
INSERT INTO service_provider_review(actor_id,city_id,org_id,state)
  SELECT actor_id,city_id,org_id,CASE WHEN actor_id='provider-applicant' THEN 'draft' ELSE 'approved' END FROM grant_scope WHERE role='provider';
INSERT INTO service_trust_scope VALUES ('trust','bengaluru');
CREATE TABLE service_package (
  id TEXT PRIMARY KEY, city_id TEXT NOT NULL REFERENCES city(id), org_id TEXT NOT NULL REFERENCES organization(id),
  name TEXT NOT NULL, description TEXT NOT NULL, price INTEGER NOT NULL CHECK(price>0),
  minutes INTEGER NOT NULL CHECK(minutes BETWEEN 15 AND 480)
) STRICT;
INSERT INTO service_package VALUES ('pilot-cleaning','bengaluru','field','Home cleaning · service pilot','One-hour synthetic appointment.',119900,60);
CREATE TABLE service_slot (
  listing_id TEXT PRIMARY KEY REFERENCES listing(id), package_id TEXT NOT NULL REFERENCES service_package(id),
  provider_id TEXT NOT NULL REFERENCES actor(id), start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL CHECK(end_ms>start_ms), active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
) STRICT;
CREATE INDEX service_slot_capacity ON service_slot(provider_id,start_ms,end_ms);
INSERT INTO listing VALUES
 ('pilot-cleaning-a','service','bengaluru','field','Home cleaning · service pilot','One-hour synthetic appointment.',119900,1,0,
  strftime('%Y-%m-%dT04:30:00.000Z','now','+2 days'),strftime('%Y-%m-%dT05:30:00.000Z','now','+2 days')),
 ('pilot-cleaning-b','service','bengaluru','field','Home cleaning · service pilot','One-hour synthetic appointment.',119900,1,0,
  strftime('%Y-%m-%dT04:30:00.000Z','now','+2 days'),strftime('%Y-%m-%dT05:30:00.000Z','now','+2 days')),
 ('pilot-cleaning-c','service','bengaluru','field','Home cleaning · service pilot','One-hour synthetic appointment.',119900,1,0,
  strftime('%Y-%m-%dT04:30:00.000Z','now','+3 days'),strftime('%Y-%m-%dT05:30:00.000Z','now','+3 days'));
INSERT INTO service_slot(listing_id,package_id,provider_id,start_ms,end_ms)
  SELECT id,'pilot-cleaning', CASE id WHEN 'pilot-cleaning-b' THEN 'provider-backup' ELSE 'provider' END,
         unixepoch(slot_start)*1000, unixepoch(slot_end)*1000 FROM listing WHERE id IN ('pilot-cleaning-a','pilot-cleaning-b','pilot-cleaning-c');
CREATE TABLE service_booking (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES actor(id), city_id TEXT NOT NULL REFERENCES city(id),
  org_id TEXT NOT NULL REFERENCES organization(id), slot_id TEXT NOT NULL REFERENCES service_slot(listing_id),
  zone TEXT NOT NULL, currency TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0), hold_until INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('held','expired','cancelled','late_refunded','pending_assignment','assigned','accepted','arrived','completed','no_show','refunded')),
  assigned_to TEXT REFERENCES actor(id), visit INTEGER NOT NULL DEFAULT 1 CHECK(visit>0)
) STRICT;
CREATE INDEX service_held_due ON service_booking(hold_until) WHERE state='held';
CREATE INDEX service_booking_slot ON service_booking(slot_id,state);
CREATE TABLE service_command (
  actor_id TEXT NOT NULL REFERENCES actor(id), id TEXT NOT NULL, hash TEXT NOT NULL, location TEXT NOT NULL,
  PRIMARY KEY(actor_id,id)
) STRICT;
CREATE TABLE service_capture (
  reference TEXT PRIMARY KEY, booking_id TEXT NOT NULL REFERENCES service_booking(id), amount INTEGER NOT NULL,
  extra_id TEXT, outcome TEXT NOT NULL
) STRICT;
CREATE TABLE service_extra (
  id TEXT PRIMARY KEY, booking_id TEXT NOT NULL REFERENCES service_booking(id), description TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>0), state TEXT NOT NULL CHECK(state IN ('offered','accepted','declined','paid'))
) STRICT;
CREATE TABLE service_issue (
  id TEXT PRIMARY KEY, booking_id TEXT NOT NULL REFERENCES service_booking(id), opened_by TEXT NOT NULL REFERENCES actor(id),
  kind TEXT NOT NULL CHECK(kind IN ('support','safety','no_show')), note TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('open','resolved'))
) STRICT;
CREATE TABLE service_event (
  id INTEGER PRIMARY KEY, booking_id TEXT REFERENCES service_booking(id), actor_id TEXT REFERENCES actor(id),
  action TEXT NOT NULL, detail TEXT NOT NULL, private INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
) STRICT;
CREATE INDEX service_event_booking ON service_event(booking_id,id);
CREATE TABLE service_journal (
  booking_id TEXT NOT NULL REFERENCES service_booking(id), operation TEXT NOT NULL, line INTEGER NOT NULL,
  debit TEXT NOT NULL, credit TEXT NOT NULL CHECK(debit<>credit), amount INTEGER NOT NULL CHECK(amount>0),
  PRIMARY KEY(booking_id,operation,line)
) STRICT;
CREATE TABLE service_payout (
  booking_id TEXT PRIMARY KEY REFERENCES service_booking(id), amount INTEGER NOT NULL CHECK(amount>0),
  maker TEXT NOT NULL REFERENCES actor(id), checker TEXT REFERENCES actor(id), reference TEXT UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('prepared','submitted','mismatch','reconciled','reversed'))
) STRICT;
CREATE TABLE service_report (
  id INTEGER PRIMARY KEY, booking_id TEXT NOT NULL REFERENCES service_booking(id),
  actor_id TEXT NOT NULL REFERENCES actor(id), reference TEXT NOT NULL, amount INTEGER NOT NULL,
  currency TEXT NOT NULL, matched INTEGER NOT NULL CHECK(matched IN (0,1))
) STRICT;
-- The previous release can reopen this database while pilot reservations still exist.
CREATE TRIGGER service_capacity_legacy_assignment
BEFORE UPDATE OF assignee ON sale
WHEN NEW.kind='service' AND NEW.assignee IS NOT NULL AND EXISTS (
  SELECT 1 FROM service_booking b JOIN service_slot s ON s.listing_id=b.slot_id
  WHERE s.provider_id=NEW.assignee AND b.state IN ('held','pending_assignment','assigned','accepted','arrived')
    AND s.start_ms<unixepoch(NEW.slot_end)*1000 AND s.end_ms>unixepoch(NEW.slot_start)*1000
)
BEGIN
  SELECT RAISE(ABORT,'Provider capacity reserved by a service pilot booking');
END;
CREATE TRIGGER service_customer_legacy_booking
BEFORE INSERT ON sale
WHEN NEW.kind='service' AND EXISTS (
  SELECT 1 FROM service_booking b JOIN service_slot s ON s.listing_id=b.slot_id
  WHERE b.customer_id=NEW.customer_id AND b.state IN ('held','pending_assignment','assigned','accepted','arrived')
    AND s.start_ms<unixepoch(NEW.slot_end)*1000 AND s.end_ms>unixepoch(NEW.slot_start)*1000
)
BEGIN
  SELECT RAISE(ABORT,'Customer capacity reserved by a service pilot booking');
END;
