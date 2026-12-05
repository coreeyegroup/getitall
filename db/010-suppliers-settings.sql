-- 010 · Suppliers, shared products across distributors, and platform settings (DEC-10, DEC-11, DEC-12).
-- Rollback-safe (DEC-4): new tables only, plus a rebuild of sku_offer (a 0.9.0 table) with the same three columns, so
-- 0.9.0's positional INSERT still works. 0.8.0 never reads any of these tables.

-- What an organisation may do on the platform. One organisation may hold several capabilities.
CREATE TABLE organization_capability (
  org_id TEXT NOT NULL REFERENCES organization(id),
  capability TEXT NOT NULL CHECK (capability IN ('supplier','distributor','service')),
  PRIMARY KEY (org_id, capability)
) STRICT;
INSERT INTO organization_capability
  SELECT DISTINCT org_id,'distributor' FROM grant_scope WHERE role='seller' AND org_id<>''
  UNION SELECT DISTINCT org_id,'service' FROM grant_scope WHERE role='provider' AND org_id<>'';

-- Supplier staff belong to a supplier organisation; suppliers are not tied to one city.
CREATE TABLE supplier_member (
  actor_id TEXT NOT NULL REFERENCES actor(id),
  org_id TEXT NOT NULL REFERENCES organization(id),
  PRIMARY KEY (actor_id, org_id)
) STRICT;

-- A supplier authorises a distributor to offer its products. Revoking stops new offers; existing ones stay visible
-- to the distributor, who can hide them.
CREATE TABLE supplier_authorisation (
  supplier_org TEXT NOT NULL REFERENCES organization(id),
  distributor_org TEXT NOT NULL REFERENCES organization(id),
  state TEXT NOT NULL CHECK (state IN ('active','revoked')),
  changed_by TEXT NOT NULL REFERENCES actor(id), changed_ms INTEGER NOT NULL,
  PRIMARY KEY (supplier_org, distributor_org),
  CHECK (supplier_org <> distributor_org)
) STRICT;

-- Supplier actions (products, SKUs, authorisations) are audited append-only and run as idempotent commands.
CREATE TABLE supplier_event (
  id INTEGER PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organization(id), actor_id TEXT NOT NULL REFERENCES actor(id),
  action TEXT NOT NULL, detail TEXT NOT NULL, created_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER supplier_event_no_update BEFORE UPDATE ON supplier_event
BEGIN SELECT RAISE(ABORT,'Supplier audit is append-only'); END;
CREATE TRIGGER supplier_event_no_delete BEFORE DELETE ON supplier_event
BEGIN SELECT RAISE(ABORT,'Supplier audit is append-only'); END;
CREATE TABLE supplier_command (
  actor_id TEXT NOT NULL REFERENCES actor(id), id TEXT NOT NULL, hash TEXT NOT NULL, location TEXT NOT NULL,
  PRIMARY KEY (actor_id, id)
) STRICT;

-- Platform administrators manage categories, organisations, people and their roles (settings).
CREATE TABLE platform_admin (actor_id TEXT PRIMARY KEY REFERENCES actor(id)) STRICT;

CREATE TABLE settings_event (
  id INTEGER PRIMARY KEY, actor_id TEXT NOT NULL REFERENCES actor(id), action TEXT NOT NULL,
  subject TEXT NOT NULL, detail TEXT NOT NULL, created_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER settings_event_no_update BEFORE UPDATE ON settings_event
BEGIN SELECT RAISE(ABORT,'Settings audit is append-only'); END;
CREATE TRIGGER settings_event_no_delete BEFORE DELETE ON settings_event
BEGIN SELECT RAISE(ABORT,'Settings audit is append-only'); END;
CREATE TABLE settings_command (
  actor_id TEXT NOT NULL REFERENCES actor(id), id TEXT NOT NULL, hash TEXT NOT NULL, location TEXT NOT NULL,
  PRIMARY KEY (actor_id, id)
) STRICT;

-- Several distributors may now offer the same SKU in one city (one offer per distributor). The listing's organisation
-- is the distributor; it must own the product or be authorised by the product's supplier.
CREATE TABLE sku_offer_next (
  listing_id TEXT PRIMARY KEY REFERENCES listing(id),
  sku_id TEXT NOT NULL REFERENCES sku(id),
  city_id TEXT NOT NULL REFERENCES city(id)
) STRICT;
INSERT INTO sku_offer_next SELECT listing_id, sku_id, city_id FROM sku_offer;
DROP TABLE sku_offer;
ALTER TABLE sku_offer_next RENAME TO sku_offer;
CREATE INDEX sku_offer_sku_city ON sku_offer(sku_id, city_id);
CREATE TRIGGER sku_offer_matches_listing BEFORE INSERT ON sku_offer
WHEN NOT EXISTS (
  SELECT 1 FROM listing l JOIN sku k ON k.id=NEW.sku_id JOIN catalogue_product p ON p.id=k.product_id
  WHERE l.id=NEW.listing_id AND l.kind='product' AND l.city_id=NEW.city_id AND (l.org_id=p.org_id OR EXISTS (
    SELECT 1 FROM supplier_authorisation a WHERE a.supplier_org=p.org_id AND a.distributor_org=l.org_id AND a.state='active')))
BEGIN SELECT RAISE(ABORT,'A SKU offer must be a product listing in the same city by the product owner or an authorised distributor'); END;
CREATE TRIGGER sku_offer_one_per_distributor BEFORE INSERT ON sku_offer
WHEN EXISTS (
  SELECT 1 FROM sku_offer o JOIN listing l ON l.id=o.listing_id
  WHERE o.sku_id=NEW.sku_id AND o.city_id=NEW.city_id AND l.org_id=(SELECT org_id FROM listing WHERE id=NEW.listing_id))
BEGIN SELECT RAISE(ABORT,'This distributor already offers that SKU in this city'); END;

-- Synthetic demo data: a supplier organisation and person, and a platform admin.
INSERT INTO organization VALUES ('brightlite','Brightlite Lighting (supplier)',1);
INSERT INTO organization_capability VALUES ('brightlite','supplier');
INSERT INTO actor VALUES ('supplier','Sunil · Supplier'), ('admin','Aarav · Platform admin');
INSERT INTO supplier_member VALUES ('supplier','brightlite');
INSERT INTO supplier_authorisation VALUES ('brightlite','supply','active','supplier',0);
INSERT INTO platform_admin VALUES ('admin');
INSERT INTO grant_scope VALUES ('admin','operator','bengaluru',''), ('admin','operator','mysuru','');
INSERT INTO catalogue_product VALUES
  ('brightlite-led-bulb','brightlite','lighting','LED bulb 9W','Energy-saving 9-watt LED bulb with a B22 base.','Brightlite','active',0);
INSERT INTO sku VALUES
  ('brightlite-led-warm','brightlite-led-bulb','BL-LED9-WW','{"Colour":"Warm white"}'),
  ('brightlite-led-cool','brightlite-led-bulb','BL-LED9-CW','{"Colour":"Cool white"}');
