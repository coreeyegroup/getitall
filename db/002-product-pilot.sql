CREATE TABLE seller_review (
  city_id TEXT NOT NULL REFERENCES city(id), org_id TEXT NOT NULL REFERENCES organization(id),
  state TEXT NOT NULL CHECK (state IN ('draft','submitted','approved','declined')), note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (city_id, org_id)
) STRICT;
INSERT INTO seller_review(city_id,org_id,state)
  SELECT DISTINCT city_id,org_id,'approved' FROM grant_scope WHERE role='seller';
INSERT INTO organization VALUES ('north','North Demo Supplies',0);
INSERT INTO actor VALUES ('seller-applicant','Anika · Seller applicant'), ('finance-review','Nikhil · Finance reviewer');
INSERT INTO grant_scope VALUES ('seller-applicant','seller','bengaluru','north'), ('finance-review','finance','bengaluru','');
INSERT INTO seller_review(city_id,org_id,state) VALUES ('bengaluru','north','draft');

CREATE TABLE product_cart (
  customer_id TEXT NOT NULL REFERENCES actor(id), listing_id TEXT NOT NULL REFERENCES listing(id),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  price INTEGER NOT NULL CHECK (price > 0),
  PRIMARY KEY (customer_id,listing_id)
) STRICT;
CREATE TABLE product_order (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES actor(id),
  city_id TEXT NOT NULL REFERENCES city(id), org_id TEXT NOT NULL REFERENCES organization(id),
  zone TEXT NOT NULL, currency TEXT NOT NULL, hold_until INTEGER NOT NULL,
  request_key TEXT NOT NULL, request_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('held','expired','cancelled','payment_failed','paid','delivered','late_refunded')),
  amount INTEGER NOT NULL CHECK (amount > 0), fee INTEGER NOT NULL CHECK (fee >= 0 AND fee < amount),
  UNIQUE (customer_id,request_key)
) STRICT;
CREATE INDEX product_hold_due ON product_order(hold_until) WHERE state='held';
CREATE INDEX product_order_scope ON product_order(city_id,org_id,customer_id);
CREATE TABLE product_line (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES product_order(id),
  listing_id TEXT NOT NULL REFERENCES listing(id), name TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0), quantity INTEGER NOT NULL CHECK (quantity > 0),
  UNIQUE (order_id,listing_id)
) STRICT;
CREATE TABLE product_payment_event (
  event_id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES product_order(id),
  amount INTEGER NOT NULL, currency TEXT NOT NULL, outcome TEXT NOT NULL
) STRICT;
CREATE TABLE product_shipment (
  id TEXT PRIMARY KEY, line_id TEXT NOT NULL REFERENCES product_line(id), quantity INTEGER NOT NULL CHECK (quantity > 0),
  tracking TEXT NOT NULL UNIQUE, state TEXT NOT NULL CHECK (state IN ('shipped','delivered'))
) STRICT;
CREATE TABLE product_return (
  id TEXT PRIMARY KEY, line_id TEXT NOT NULL REFERENCES product_line(id), quantity INTEGER NOT NULL CHECK (quantity > 0),
  reason TEXT NOT NULL, amount INTEGER NOT NULL, fee INTEGER NOT NULL,
  disposition TEXT CHECK (disposition IN ('restock','damaged')),
  state TEXT NOT NULL CHECK (state IN ('requested','declined','received','refunded'))
) STRICT;
CREATE TABLE product_payout (
  order_id TEXT PRIMARY KEY REFERENCES product_order(id), amount INTEGER NOT NULL CHECK (amount > 0),
  maker TEXT NOT NULL REFERENCES actor(id), checker TEXT REFERENCES actor(id), provider_ref TEXT UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('proposed','submitted','mismatch','reconciled','reversed'))
) STRICT;
CREATE TABLE product_case (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES product_order(id),
  reason TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('open','resolved'))
) STRICT;
CREATE TABLE product_event (
  id INTEGER PRIMARY KEY, order_id TEXT REFERENCES product_order(id), city_id TEXT NOT NULL REFERENCES city(id),
  actor_id TEXT REFERENCES actor(id), action TEXT NOT NULL, detail TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE INDEX product_event_timeline ON product_event(order_id,id);
CREATE TABLE product_journal (
  order_id TEXT NOT NULL REFERENCES product_order(id), operation TEXT NOT NULL, line INTEGER NOT NULL,
  debit TEXT NOT NULL, credit TEXT NOT NULL CHECK (credit <> debit),
  amount INTEGER NOT NULL CHECK (amount > 0),
  PRIMARY KEY (order_id,operation,line)
) STRICT;
CREATE TABLE product_command (
  actor_id TEXT NOT NULL REFERENCES actor(id), id TEXT NOT NULL,
  request_hash TEXT NOT NULL, location TEXT NOT NULL,
  PRIMARY KEY (actor_id,id)
) STRICT;
CREATE TABLE product_settlement_report (
  id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES product_order(id),
  checked_by TEXT NOT NULL REFERENCES actor(id), reference TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0), currency TEXT NOT NULL,
  matched INTEGER NOT NULL CHECK (matched IN (0,1))
) STRICT;
