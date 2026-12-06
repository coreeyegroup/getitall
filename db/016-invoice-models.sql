-- 016 · Invoice models selectable in settings (O-3, owner's rule: build every option and keep them open; DEC-26).
-- Rollback-safe (DEC-4): new tables and triggers only; tax_document keeps its shape, so 0.15.0 still reads every
-- document. The model that applied to an order or booking is fixed when its first invoice is issued.

-- law: follow GST law per line (DEC-19, the default). agent: the platform issues each invoice in the seller's or
-- provider's name as their agent. reseller: the platform buys from the partner and sells to the customer itself.
-- Versioned and append-only: the newest row for a scope wins; active=0 withdraws a scope. '' means "any".
CREATE TABLE invoice_model_rule (
  id INTEGER PRIMARY KEY, city_id TEXT NOT NULL DEFAULT '', category_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL CHECK (model IN ('law','agent','reseller')), active INTEGER NOT NULL CHECK (active IN (0,1)),
  note TEXT NOT NULL DEFAULT '', set_by TEXT REFERENCES actor(id), set_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX invoice_model_rule_scope ON invoice_model_rule(city_id, category_id, id);
CREATE TRIGGER invoice_model_rule_no_update BEFORE UPDATE ON invoice_model_rule
BEGIN SELECT RAISE(ABORT,'Invoice model rules are versioned; add a new row'); END;
CREATE TRIGGER invoice_model_rule_no_delete BEFORE DELETE ON invoice_model_rule
BEGIN SELECT RAISE(ABORT,'Invoice model rules are versioned; add a new row'); END;

-- Which model an order or booking was invoiced under (fixed at its first invoice; absent means law, as before 0.16.0).
CREATE TABLE tax_subject_model (
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('product_order','service_booking')), subject_id TEXT NOT NULL,
  model TEXT NOT NULL CHECK (model IN ('law','agent','reseller')), rule_id INTEGER REFERENCES invoice_model_rule(id),
  decided_ms INTEGER NOT NULL,
  PRIMARY KEY (subject_kind, subject_id)
) STRICT;
CREATE TRIGGER tax_subject_model_fixed BEFORE UPDATE ON tax_subject_model
BEGIN SELECT RAISE(ABORT,'The invoice model of an order or booking never changes'); END;
CREATE TRIGGER tax_subject_model_kept BEFORE DELETE ON tax_subject_model
BEGIN SELECT RAISE(ABORT,'The invoice model of an order or booking never changes'); END;

-- Reseller model: the purchase invoice the platform expects from the partner for each settled order or booking, to
-- match against the partner's own invoice (input tax credit). The partner issues the real invoice; this is the
-- platform's expectation, never a document of its own.
CREATE TABLE reseller_purchase (
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('product_order','service_booking')), subject_id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES organization(id), supplier_gstin TEXT, supplier_state TEXT,
  taxable INTEGER NOT NULL, cgst INTEGER NOT NULL, sgst INTEGER NOT NULL, igst INTEGER NOT NULL, total INTEGER NOT NULL,
  lines TEXT NOT NULL CHECK (json_valid(lines)), recorded_ms INTEGER NOT NULL,
  PRIMARY KEY (subject_kind, subject_id),
  CHECK (total = taxable + cgst + sgst + igst)
) STRICT;
CREATE TRIGGER reseller_purchase_fixed BEFORE UPDATE ON reseller_purchase
BEGIN SELECT RAISE(ABORT,'Purchase expectations are never edited'); END;
CREATE TRIGGER reseller_purchase_kept BEFORE DELETE ON reseller_purchase
BEGIN SELECT RAISE(ABORT,'Purchase expectations are never edited'); END;
