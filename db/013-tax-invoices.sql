-- 013 · GST tax rules, tax invoices, bills of supply, credit notes, commission invoices and payout statements
-- (G-05, DEC-19, DEC-20, DEC-21). Rollback-safe (DEC-4): new tables, indexes, triggers and seed rows only. Older
-- releases never read these tables; orders, bookings, refunds and payouts an older release records after a rollback
-- get their documents at the next start (taxes.backfill()).

-- Which state each city is in, for the place of supply (intra-state CGST + SGST, otherwise IGST).
CREATE TABLE city_tax_state (
  city_id TEXT PRIMARY KEY REFERENCES city(id),
  state_code TEXT NOT NULL CHECK (length(state_code) = 2),
  changed_by TEXT NOT NULL REFERENCES actor(id), changed_ms INTEGER NOT NULL
) STRICT;
INSERT INTO city_tax_state SELECT id, '29', 'operator', 0 FROM city WHERE id IN ('bengaluru','mysuru');

-- The platform's own tax identity and the statutory rates it applies. One row; every change is a new version.
CREATE TABLE platform_tax_profile (
  version INTEGER PRIMARY KEY,
  legal_name TEXT NOT NULL, gstin TEXT CHECK (gstin IS NULL OR length(gstin) = 15),
  state_code TEXT NOT NULL CHECK (length(state_code) = 2), address TEXT NOT NULL,
  commission_sac TEXT NOT NULL, commission_gst_bps INTEGER NOT NULL CHECK (commission_gst_bps BETWEEN 0 AND 4000),
  tcs_bps INTEGER NOT NULL CHECK (tcs_bps BETWEEN 0 AND 500),
  tds_bps INTEGER NOT NULL CHECK (tds_bps BETWEEN 0 AND 500),
  changed_by TEXT NOT NULL REFERENCES actor(id), changed_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER platform_tax_profile_fixed BEFORE UPDATE ON platform_tax_profile
BEGIN SELECT RAISE(ABORT,'Tax profile versions are fixed; add a new version'); END;
INSERT INTO platform_tax_profile VALUES
  (1,'Get It All (sandbox entity)',NULL,'29','Synthetic address, Bengaluru','998599',1800,50,10,'operator',0);

-- GST treatment per category. The deepest category with a rule wins; each change is a new version (effective at
-- the time it is set) and documents keep the values they were issued with.
-- liability: 'supplier' = the seller or provider charges GST on its own invoice (if registered);
--            'eco_9_5'  = notified services where the e-commerce operator pays GST (CGST Act s.9(5)) unless the
--                         provider is itself GST-registered.
CREATE TABLE tax_rule (
  id INTEGER PRIMARY KEY, category_id TEXT NOT NULL REFERENCES category(id),
  hsn_sac TEXT NOT NULL CHECK (hsn_sac = '' OR (length(hsn_sac) BETWEEN 4 AND 8 AND hsn_sac NOT GLOB '*[^0-9]*')),
  rate_bps INTEGER NOT NULL CHECK (rate_bps BETWEEN 0 AND 4000),
  liability TEXT NOT NULL CHECK (liability IN ('supplier','eco_9_5')),
  note TEXT NOT NULL DEFAULT '',
  set_by TEXT NOT NULL REFERENCES actor(id), set_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX tax_rule_category ON tax_rule(category_id, id);
CREATE TRIGGER tax_rule_fixed BEFORE UPDATE ON tax_rule
BEGIN SELECT RAISE(ABORT,'Tax rules are versioned; add a new rule'); END;
CREATE TRIGGER tax_rule_kept BEFORE DELETE ON tax_rule
BEGIN SELECT RAISE(ABORT,'Tax rules are versioned; add a new rule'); END;
-- Synthetic starting points for the seeded categories. A chartered accountant must confirm codes and rates.
INSERT INTO tax_rule(category_id,hsn_sac,rate_bps,liability,note,set_by,set_ms) VALUES
  ('home-living','9403',1800,'supplier','Seed: confirm with CA','operator',0),
  ('lighting','9405',1800,'supplier','Seed: confirm with CA','operator',0),
  ('kitchen','7323',1200,'supplier','Seed: confirm with CA','operator',0),
  ('tools-hardware','8205',1800,'supplier','Seed: confirm with CA','operator',0),
  ('hand-tools','8205',1800,'supplier','Seed: confirm with CA','operator',0),
  ('general-products','',1800,'supplier','Seed: no HSN yet; confirm with CA','operator',0),
  ('home-services','9985',1800,'eco_9_5','Seed: housekeeping-type services via ECO; confirm with CA','operator',0),
  ('cleaning','9985',1800,'eco_9_5','Seed: confirm with CA','operator',0),
  ('appliances','9987',1800,'eco_9_5','Seed: confirm with CA','operator',0),
  ('general-services','9997',1800,'supplier','Seed: confirm with CA','operator',0);

-- Number series per issuer, document type and Indian financial year (April–March): consecutive, never reused.
CREATE TABLE tax_series (
  issuer TEXT NOT NULL, kind TEXT NOT NULL, fy TEXT NOT NULL, last INTEGER NOT NULL CHECK (last >= 0),
  PRIMARY KEY (issuer, kind, fy)
) STRICT;

-- Issued documents. Immutable: a correction is a credit note, never an edit.
-- kind: tax_invoice (GST charged), bill_of_supply (issuer not GST-registered), credit_note, commission_invoice.
CREATE TABLE tax_document (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('tax_invoice','bill_of_supply','credit_note','commission_invoice')),
  number TEXT NOT NULL, fy TEXT NOT NULL, issuer TEXT NOT NULL,
  issuer_name TEXT NOT NULL, issuer_gstin TEXT, issuer_state TEXT NOT NULL, issuer_address TEXT NOT NULL,
  recipient_kind TEXT NOT NULL CHECK (recipient_kind IN ('customer','partner')),
  recipient_id TEXT NOT NULL, recipient_name TEXT NOT NULL, recipient_gstin TEXT,
  place_state TEXT NOT NULL, city_id TEXT NOT NULL REFERENCES city(id), org_id TEXT NOT NULL REFERENCES organization(id),
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('product_order','service_booking')), subject_id TEXT NOT NULL,
  original_id TEXT REFERENCES tax_document(id),
  currency TEXT NOT NULL,
  taxable INTEGER NOT NULL, cgst INTEGER NOT NULL, sgst INTEGER NOT NULL, igst INTEGER NOT NULL, total INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '', flags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(flags)),
  issued_ms INTEGER NOT NULL,
  UNIQUE (issuer, kind, fy, number),
  CHECK (taxable >= 0 AND cgst >= 0 AND sgst >= 0 AND igst >= 0 AND total = taxable + cgst + sgst + igst),
  CHECK ((kind = 'credit_note') = (original_id IS NOT NULL))
) STRICT;
CREATE INDEX tax_document_subject ON tax_document(subject_kind, subject_id, issued_ms);
CREATE INDEX tax_document_org ON tax_document(org_id, issued_ms);
CREATE INDEX tax_document_recipient ON tax_document(recipient_id, issued_ms);
CREATE TRIGGER tax_document_fixed BEFORE UPDATE ON tax_document
BEGIN SELECT RAISE(ABORT,'Tax documents are immutable; issue a credit note'); END;
CREATE TRIGGER tax_document_kept BEFORE DELETE ON tax_document
BEGIN SELECT RAISE(ABORT,'Tax documents are never deleted'); END;

CREATE TABLE tax_document_line (
  document_id TEXT NOT NULL REFERENCES tax_document(id), line INTEGER NOT NULL CHECK (line > 0),
  description TEXT NOT NULL, hsn_sac TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity > 0),
  rate_bps INTEGER NOT NULL, taxable INTEGER NOT NULL, cgst INTEGER NOT NULL, sgst INTEGER NOT NULL, igst INTEGER NOT NULL,
  total INTEGER NOT NULL, source_kind TEXT NOT NULL, source_id TEXT NOT NULL,
  PRIMARY KEY (document_id, line),
  CHECK (total = taxable + cgst + sgst + igst)
) STRICT;
CREATE INDEX tax_document_line_source ON tax_document_line(source_kind, source_id);
CREATE TRIGGER tax_document_line_fixed BEFORE UPDATE ON tax_document_line
BEGIN SELECT RAISE(ABORT,'Tax documents are immutable; issue a credit note'); END;
CREATE TRIGGER tax_document_line_kept BEFORE DELETE ON tax_document_line
BEGIN SELECT RAISE(ABORT,'Tax documents are never deleted'); END;

-- One statement per payout: what the customer paid, refunds, commission (with its own invoice), what was paid out,
-- and the statutory amounts (TCS, TDS, GST the platform owes under s.9(5)) the sandbox computes but does not yet
-- deduct (DEC-21).
CREATE TABLE payout_statement (
  id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('product_order','service_booking')), subject_id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES organization(id), city_id TEXT NOT NULL REFERENCES city(id), currency TEXT NOT NULL,
  sales INTEGER NOT NULL, refunds INTEGER NOT NULL, commission INTEGER NOT NULL,
  commission_document_id TEXT REFERENCES tax_document(id), payout INTEGER NOT NULL,
  tcs INTEGER NOT NULL, tds INTEGER NOT NULL, eco_gst INTEGER NOT NULL,
  issued_ms INTEGER NOT NULL,
  UNIQUE (subject_kind, subject_id)
) STRICT;
CREATE INDEX payout_statement_org ON payout_statement(org_id, issued_ms);
CREATE TRIGGER payout_statement_fixed BEFORE UPDATE ON payout_statement
BEGIN SELECT RAISE(ABORT,'Payout statements are immutable'); END;
CREATE TRIGGER payout_statement_kept BEFORE DELETE ON payout_statement
BEGIN SELECT RAISE(ABORT,'Payout statements are never deleted'); END;

CREATE TABLE tax_event (
  id INTEGER PRIMARY KEY, actor_id TEXT REFERENCES actor(id), action TEXT NOT NULL, subject TEXT NOT NULL,
  detail TEXT NOT NULL, created_ms INTEGER NOT NULL
) STRICT;
CREATE TRIGGER tax_event_no_update BEFORE UPDATE ON tax_event
BEGIN SELECT RAISE(ABORT,'Tax events are append-only'); END;
CREATE TRIGGER tax_event_no_delete BEFORE DELETE ON tax_event
BEGIN SELECT RAISE(ABORT,'Tax events are append-only'); END;
