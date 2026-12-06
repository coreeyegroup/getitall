-- 014 · Stock locations and an append-only stock ledger (G-13, DEC-22). Rollback-safe (DEC-4): new tables, indexes and
-- triggers only. listing.units stays the sellable number every release reads and writes; the ledger explains it per
-- location. Changes an older release makes after a rollback are recorded at the next start (inventory.backfill()).

-- Where a distributor keeps stock in a city: a shop, warehouse or dark store.
CREATE TABLE stock_location (
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organization(id), city_id TEXT NOT NULL REFERENCES city(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80), address TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0,1)),
  created_by TEXT REFERENCES actor(id), created_ms INTEGER NOT NULL,
  UNIQUE (org_id, city_id, name)
) STRICT;
CREATE INDEX stock_location_scope ON stock_location(org_id, city_id, created_ms);

-- Who added, deactivated or reactivated a location, and when. Never edited or deleted.
CREATE TABLE stock_location_event (
  id INTEGER PRIMARY KEY, location_id TEXT NOT NULL REFERENCES stock_location(id),
  action TEXT NOT NULL CHECK (action IN ('added','deactivated','reactivated')),
  actor_id TEXT REFERENCES actor(id), created_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER stock_location_event_no_update BEFORE UPDATE ON stock_location_event
BEGIN SELECT RAISE(ABORT,'Location events are append-only'); END;
CREATE TRIGGER stock_location_event_no_delete BEFORE DELETE ON stock_location_event
BEGIN SELECT RAISE(ABORT,'Location events are append-only'); END;

-- Every change of units on hand at a location. On hand = sum(delta). Never edited or deleted.
-- reason: opening (first balance), receive, count (physical count), transfer_in / transfer_out, shipment (product
-- order), return_restock, legacy_shipment (pre-0.9 sale), adjust (seller changed stock on the listing),
-- reconcile (a change no command explained, for example by an older release after a rollback).
CREATE TABLE stock_movement (
  id INTEGER PRIMARY KEY, location_id TEXT NOT NULL REFERENCES stock_location(id), listing_id TEXT NOT NULL REFERENCES listing(id),
  delta INTEGER NOT NULL CHECK (delta <> 0),
  reason TEXT NOT NULL CHECK (reason IN ('opening','receive','count','transfer_in','transfer_out','shipment','return_restock','legacy_shipment','adjust','reconcile')),
  reference TEXT, note TEXT NOT NULL DEFAULT '', actor_id TEXT REFERENCES actor(id), created_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX stock_movement_balance ON stock_movement(listing_id, location_id);
CREATE INDEX stock_movement_recent ON stock_movement(location_id, id);
CREATE TRIGGER stock_movement_no_update BEFORE UPDATE ON stock_movement
BEGIN SELECT RAISE(ABORT,'Stock movements are append-only'); END;
CREATE TRIGGER stock_movement_no_delete BEFORE DELETE ON stock_movement
BEGIN SELECT RAISE(ABORT,'Stock movements are append-only'); END;

-- Events already reflected in the ledger (a shipment, a restocked return, a legacy sale), so each counts once,
-- including those that happened before the ledger began.
CREATE TABLE stock_applied (
  kind TEXT NOT NULL CHECK (kind IN ('shipment','return_restock','legacy_shipment')), reference TEXT NOT NULL,
  PRIMARY KEY (kind, reference)
) STRICT;

-- Which location a shipment left from (chosen when shipping, or the default location).
CREATE TABLE shipment_location (
  shipment_id TEXT PRIMARY KEY REFERENCES product_shipment(id), location_id TEXT NOT NULL REFERENCES stock_location(id)
) STRICT;

CREATE TABLE inventory_command (
  actor_id TEXT NOT NULL REFERENCES actor(id), id TEXT NOT NULL, hash TEXT NOT NULL, location TEXT NOT NULL,
  PRIMARY KEY (actor_id, id)
) STRICT;
