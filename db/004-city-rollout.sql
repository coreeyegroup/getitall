CREATE TABLE city_rollout (
  city_id TEXT PRIMARY KEY REFERENCES city(id), mode TEXT NOT NULL CHECK(mode IN ('closed','invite','open','paused')),
  products INTEGER NOT NULL CHECK(products IN (0,1)), services INTEGER NOT NULL CHECK(services IN (0,1)),
  support_owner TEXT NOT NULL REFERENCES actor(id), support_hours TEXT NOT NULL, evidence TEXT NOT NULL,
  policy_version INTEGER NOT NULL CHECK(policy_version>0),
  requested_mode TEXT CHECK(requested_mode IN ('invite','open')), requested_by TEXT REFERENCES actor(id)
) STRICT;
CREATE TABLE city_launch_reviewer (
  city_id TEXT NOT NULL REFERENCES city(id), actor_id TEXT NOT NULL REFERENCES actor(id),
  PRIMARY KEY(city_id,actor_id)
) STRICT;
CREATE TABLE city_invite (
  city_id TEXT NOT NULL REFERENCES city(id), actor_id TEXT NOT NULL REFERENCES actor(id),
  PRIMARY KEY(city_id,actor_id)
) STRICT;
CREATE TABLE city_rollout_event (
  id INTEGER PRIMARY KEY, city_id TEXT NOT NULL REFERENCES city(id), actor_id TEXT NOT NULL REFERENCES actor(id),
  action TEXT NOT NULL, policy_version INTEGER NOT NULL, detail TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE INDEX city_rollout_audit ON city_rollout_event(city_id,id DESC);
INSERT INTO actor VALUES ('launch-review','Kavya · Mysuru rollout approver'),
 ('provider-mysuru','Sana · Mysuru service applicant'), ('trust-mysuru','Hari · Mysuru safety reviewer');
INSERT INTO grant_scope VALUES ('customer-two','customer','mysuru',''),
 ('provider-mysuru','provider','mysuru','field'), ('finance','finance','mysuru',''), ('finance-review','finance','mysuru','');
INSERT INTO service_provider_review(actor_id,city_id,org_id,state) VALUES ('provider-mysuru','mysuru','field','draft');
INSERT INTO service_trust_scope VALUES ('trust-mysuru','mysuru');
INSERT INTO city_launch_reviewer VALUES ('mysuru','launch-review');
INSERT INTO city_invite VALUES ('mysuru','customer');
INSERT INTO city_rollout
 SELECT id,CASE enabled WHEN 1 THEN 'open' ELSE 'closed' END,1,1,'operator-two','09:00–18:00 India time','',1,NULL,NULL
 FROM city WHERE id='mysuru';

-- Retain intake boundaries if an older executable is restored.
CREATE TRIGGER rollout_guard_city_mode BEFORE UPDATE OF enabled ON city
WHEN EXISTS (SELECT 1 FROM city_rollout r WHERE r.city_id=NEW.id
 AND NEW.enabled<>(r.mode IN ('invite','open')))
BEGIN
 SELECT RAISE(ABORT,'Managed city intake must be changed in the rollout dashboard');
END;

CREATE TRIGGER rollout_guard_legacy_order BEFORE INSERT ON sale
WHEN EXISTS (
 SELECT 1 FROM city_rollout r WHERE r.city_id=NEW.city_id AND
 (r.mode IN ('closed','paused') OR (NEW.kind='product' AND r.products=0) OR (NEW.kind='service' AND r.services=0) OR
  (r.mode='invite' AND NOT EXISTS (SELECT 1 FROM city_invite WHERE city_id=NEW.city_id AND actor_id=NEW.customer_id)))
)
BEGIN
 SELECT RAISE(ABORT,'Managed city intake is restricted');
END;

CREATE TRIGGER rollout_guard_product_order BEFORE INSERT ON product_order
WHEN EXISTS (
 SELECT 1 FROM city_rollout r WHERE r.city_id=NEW.city_id AND
 (r.mode IN ('closed','paused') OR r.products=0 OR
  (r.mode='invite' AND NOT EXISTS (SELECT 1 FROM city_invite WHERE city_id=NEW.city_id AND actor_id=NEW.customer_id)))
)
BEGIN
 SELECT RAISE(ABORT,'Managed city product intake is restricted');
END;

CREATE TRIGGER rollout_guard_service_booking BEFORE INSERT ON service_booking
WHEN EXISTS (
 SELECT 1 FROM city_rollout r WHERE r.city_id=NEW.city_id AND
 (r.mode IN ('closed','paused') OR r.services=0 OR
  (r.mode='invite' AND NOT EXISTS (SELECT 1 FROM city_invite WHERE city_id=NEW.city_id AND actor_id=NEW.customer_id)))
)
BEGIN
 SELECT RAISE(ABORT,'Managed city service intake is restricted');
END;

CREATE TABLE city_rollout_sample (
  city_id TEXT NOT NULL REFERENCES city(id), policy_version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('product','service')), record_id TEXT NOT NULL,
  PRIMARY KEY(kind,record_id)
) STRICT;
CREATE INDEX city_rollout_sample_policy ON city_rollout_sample(city_id,policy_version,kind);
CREATE TRIGGER rollout_log_product_sample AFTER INSERT ON product_order
WHEN EXISTS (SELECT 1 FROM city_rollout r WHERE r.city_id=NEW.city_id AND r.mode='invite')
BEGIN
 INSERT INTO city_rollout_sample SELECT city_id,policy_version,'product',NEW.id FROM city_rollout WHERE city_id=NEW.city_id;
END;
CREATE TRIGGER rollout_log_service_sample AFTER INSERT ON service_booking
WHEN EXISTS (SELECT 1 FROM city_rollout r WHERE r.city_id=NEW.city_id AND r.mode='invite')
BEGIN
 INSERT INTO city_rollout_sample SELECT city_id,policy_version,'service',NEW.id FROM city_rollout WHERE city_id=NEW.city_id;
END;
