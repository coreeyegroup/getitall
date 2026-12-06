-- 012 · Partner onboarding: business profile, tax identity, bank account, documents and verification (G-06, DEC-17,
-- DEC-18). Rollback-safe (DEC-4): new tables, indexes and triggers only. Older releases never read these tables; an
-- older release can still approve a partner without verification after a rollback, which is recorded in DEC-17.

-- The business behind a distributor or service organisation, as the partner declares it. One per organisation.
-- India first: PAN and GSTIN are validated in partners.mjs; other countries add their own validators (DEC-17).
CREATE TABLE partner_profile (
  org_id TEXT PRIMARY KEY REFERENCES organization(id),
  country TEXT NOT NULL,
  legal_name TEXT NOT NULL,
  business_type TEXT NOT NULL CHECK (business_type IN ('individual','proprietorship','partnership','llp','company','other')),
  pan TEXT NOT NULL CHECK (length(pan) = 10),
  gst_status TEXT NOT NULL CHECK (gst_status IN ('registered','not_registered')),
  gstin TEXT CHECK (gstin IS NULL OR length(gstin) = 15),
  state_code TEXT NOT NULL CHECK (length(state_code) = 2),
  address TEXT NOT NULL,
  phone TEXT NOT NULL,
  updated_by TEXT NOT NULL REFERENCES actor(id), updated_ms INTEGER NOT NULL,
  CHECK ((gst_status = 'registered') = (gstin IS NOT NULL))
) STRICT;

-- Where payouts go. Only one pending or verified account per organisation; a new account replaces the old one and
-- payouts wait until the new one is verified (DEC-18). The full number is never shown to partners or in events.
CREATE TABLE partner_bank_account (
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organization(id),
  holder_name TEXT NOT NULL, ifsc TEXT NOT NULL CHECK (length(ifsc) = 11),
  account_number TEXT NOT NULL CHECK (length(account_number) BETWEEN 9 AND 18),
  state TEXT NOT NULL CHECK (state IN ('pending','verified','rejected','replaced')),
  added_by TEXT NOT NULL REFERENCES actor(id), added_ms INTEGER NOT NULL,
  decided_by TEXT REFERENCES actor(id), decided_ms INTEGER, note TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE UNIQUE INDEX partner_bank_current ON partner_bank_account(org_id) WHERE state IN ('pending','verified');
CREATE INDEX partner_bank_org ON partner_bank_account(org_id, added_ms);

-- Supporting documents. The file lives outside the database in the state directory, named by its SHA-256.
CREATE TABLE partner_document (
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organization(id),
  kind TEXT NOT NULL CHECK (kind IN ('pan','gst_certificate','bank_proof','address_proof','licence','other')),
  file_name TEXT NOT NULL, media_type TEXT NOT NULL CHECK (media_type IN ('application/pdf','image/png','image/jpeg')),
  bytes INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND 3145728), sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  state TEXT NOT NULL CHECK (state IN ('pending','accepted','rejected','withdrawn')),
  uploaded_by TEXT NOT NULL REFERENCES actor(id), uploaded_ms INTEGER NOT NULL,
  decided_by TEXT REFERENCES actor(id), decided_ms INTEGER, note TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX partner_document_org ON partner_document(org_id, uploaded_ms);

-- A reviewer's decision on one part of the profile. Editing that part removes the decision, so it is checked again.
CREATE TABLE partner_check (
  org_id TEXT NOT NULL REFERENCES organization(id),
  item TEXT NOT NULL CHECK (item IN ('identity','tax','address')),
  state TEXT NOT NULL CHECK (state IN ('verified','rejected')),
  actor_id TEXT NOT NULL REFERENCES actor(id), decided_ms INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (org_id, item)
) STRICT;

CREATE TABLE partner_event (
  id INTEGER PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organization(id), actor_id TEXT NOT NULL REFERENCES actor(id),
  action TEXT NOT NULL, detail TEXT NOT NULL, created_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX partner_event_org ON partner_event(org_id, id);
CREATE TRIGGER partner_event_no_update BEFORE UPDATE ON partner_event
BEGIN SELECT RAISE(ABORT,'Partner events are append-only'); END;
CREATE TRIGGER partner_event_no_delete BEFORE DELETE ON partner_event
BEGIN SELECT RAISE(ABORT,'Partner events are append-only'); END;

CREATE TABLE partner_command (
  actor_id TEXT NOT NULL REFERENCES actor(id), id TEXT NOT NULL, hash TEXT NOT NULL, location TEXT NOT NULL,
  PRIMARY KEY (actor_id, id)
) STRICT;
