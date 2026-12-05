-- 007 · Catalogue foundation: category tree, product masters, SKUs (variants) and city offers.
-- Rollback-safe (DEC-4): only new tables. Releases before 0.9.0 never read them, and no column is added to a table
-- that an older release writes with a positional INSERT ... VALUES. Links for rows that an older release creates are
-- filled in by catalogue.backfill() at the next startup.
CREATE TABLE category (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 50 AND id NOT GLOB '*[^a-z0-9-]*'),
  parent_id TEXT REFERENCES category(id),
  kind TEXT NOT NULL CHECK (kind IN ('product','service')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  position INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  CHECK (parent_id IS NULL OR parent_id <> id)
) STRICT;
CREATE INDEX category_parent ON category(parent_id, position);
CREATE TRIGGER category_parent_kind BEFORE INSERT ON category
WHEN NEW.parent_id IS NOT NULL AND (SELECT kind FROM category WHERE id=NEW.parent_id) IS NOT NEW.kind
BEGIN SELECT RAISE(ABORT,'A category and its parent must have the same kind'); END;
CREATE TRIGGER category_fixed_shape BEFORE UPDATE OF id, kind, parent_id ON category
BEGIN SELECT RAISE(ABORT,'Category identity, kind and parent are fixed; create a new category instead'); END;

CREATE TABLE catalogue_product (
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organization(id),
  category_id TEXT NOT NULL REFERENCES category(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL, brand TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('active','archived')),
  created_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX catalogue_product_scope ON catalogue_product(org_id, category_id);
CREATE TRIGGER catalogue_product_category_kind BEFORE INSERT ON catalogue_product
WHEN (SELECT kind FROM category WHERE id=NEW.category_id) IS NOT 'product'
BEGIN SELECT RAISE(ABORT,'A product needs a product category'); END;

-- A SKU is one sellable variant of a product (for example Colour=Black). Options are canonical JSON (sorted keys).
CREATE TABLE sku (
  id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES catalogue_product(id),
  code TEXT NOT NULL CHECK (length(code) BETWEEN 1 AND 64 AND code NOT GLOB '*[^A-Z0-9._-]*'),
  options TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(options) AND json_type(options)='object'),
  UNIQUE (product_id, code), UNIQUE (product_id, options)
) STRICT;

-- A city offer of a SKU. The listing row keeps price, stock and visibility, so carts, holds and older releases keep
-- working unchanged.
CREATE TABLE sku_offer (
  listing_id TEXT PRIMARY KEY REFERENCES listing(id),
  sku_id TEXT NOT NULL REFERENCES sku(id),
  city_id TEXT NOT NULL REFERENCES city(id),
  UNIQUE (sku_id, city_id)
) STRICT;
CREATE TRIGGER sku_offer_matches_listing BEFORE INSERT ON sku_offer
WHEN NOT EXISTS (
  SELECT 1 FROM listing l JOIN sku k ON k.id=NEW.sku_id JOIN catalogue_product p ON p.id=k.product_id
  WHERE l.id=NEW.listing_id AND l.kind='product' AND l.city_id=NEW.city_id AND l.org_id=p.org_id)
BEGIN SELECT RAISE(ABORT,'A SKU offer must be a product listing of the same seller and city'); END;

-- Services: an offering (service package, or a pre-0.9.0 service listing) belongs to one service category.
CREATE TABLE service_category (
  subject TEXT NOT NULL CHECK (subject IN ('package','listing')),
  subject_id TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES category(id),
  PRIMARY KEY (subject, subject_id)
) STRICT;
CREATE TRIGGER service_category_kind BEFORE INSERT ON service_category
WHEN (SELECT kind FROM category WHERE id=NEW.category_id) IS NOT 'service'
BEGIN SELECT RAISE(ABORT,'A service offering needs a service category'); END;

INSERT INTO category(id,parent_id,kind,name,position) VALUES
  ('home-living',NULL,'product','Home and living',10),
  ('tools-hardware',NULL,'product','Tools and hardware',20),
  ('general-products',NULL,'product','Other products',90),
  ('home-services',NULL,'service','Home services',10),
  ('general-services',NULL,'service','Other services',90);
INSERT INTO category(id,parent_id,kind,name,position) VALUES
  ('lighting','home-living','product','Lighting',10),
  ('kitchen','home-living','product','Kitchen',20),
  ('hand-tools','tools-hardware','product','Hand tools',10),
  ('cleaning','home-services','service','Cleaning',10),
  ('appliances','home-services','service','Appliance installation and repair',20);
