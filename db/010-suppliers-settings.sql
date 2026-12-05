-- 010 · Suppliers, shared products across distributors, and platform settings (DEC-10, DEC-11, DEC-12).
-- Rollback-safe (DEC-4): new tables, indexes, triggers and seed rows only. Older releases never read these tables.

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

-- Several distributors may offer the same supplier SKU in one city, one offer each (DEC-11). Additive (DEC-4):
-- sku_offer keeps the owner's own offers exactly as 0.9.0 wrote them; offers by an authorised distributor of another
-- organisation's product live here. The listing's organisation is the distributor.
CREATE TABLE distributor_offer (
  listing_id TEXT PRIMARY KEY REFERENCES listing(id),
  sku_id TEXT NOT NULL REFERENCES sku(id),
  city_id TEXT NOT NULL REFERENCES city(id),
  org_id TEXT NOT NULL REFERENCES organization(id),
  UNIQUE (sku_id, city_id, org_id)
) STRICT;
CREATE INDEX distributor_offer_sku_city ON distributor_offer(sku_id, city_id);
CREATE TRIGGER distributor_offer_authorised BEFORE INSERT ON distributor_offer
WHEN NOT EXISTS (
  SELECT 1 FROM listing l JOIN sku k ON k.id=NEW.sku_id JOIN catalogue_product p ON p.id=k.product_id
  JOIN supplier_authorisation a ON a.supplier_org=p.org_id AND a.distributor_org=NEW.org_id AND a.state='active'
  WHERE l.id=NEW.listing_id AND l.kind='product' AND l.city_id=NEW.city_id AND l.org_id=NEW.org_id AND p.org_id<>NEW.org_id)
BEGIN SELECT RAISE(ABORT,'A distributor offer must be a product listing in the same city by a distributor the supplier authorised'); END;
CREATE TRIGGER distributor_offer_fixed BEFORE UPDATE ON distributor_offer
BEGIN SELECT RAISE(ABORT,'A distributor offer is fixed; change price, stock or visibility on its listing'); END;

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
