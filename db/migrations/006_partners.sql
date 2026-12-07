-- 006 · Partners (0.24.0, Build Phase 2): suppliers, distributors, service companies, individual professionals and
-- centres; their file verified part by part by someone other than the person who entered it (business details, tax
-- IDs, bank accounts, documents with expiry), agreement versions and acceptances, partner staff, the categories each
-- partner is approved for, the places they cover, and their offers on catalogue items at their own price lists.
-- Activation is maker-checker. Only the partners module writes `partners`. Additive only.

create schema partners;

create sequence partners.partner_numbers start 1001;

-- ── partners: one business or person that sells or serves; one partner can hold several types ───────────────────
create table partners.partners (
  id uuid primary key,
  number text not null unique,                                   -- PT-1001
  legal_name text not null check (length(legal_name) between 2 and 200),
  trade_name text,
  constitution text not null check (constitution in ('individual', 'proprietor', 'partnership', 'llp', 'company', 'trust_society', 'other')),
  types text[] not null check (cardinality(types) between 1 and 5 and types <@ array['supplier', 'distributor', 'service_company', 'professional', 'centre']),
  home_node_id uuid not null references geography.nodes (id),   -- the place whose team looks after the partner (scope)
  phone text check (phone ~ '^[6-9][0-9]{9}$'),
  email text check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  address text check (length(address) between 5 and 500),
  pincode text check (pincode ~ '^[1-9][0-9]{5}$'),
  status text not null default 'applicant' check (status in ('applicant', 'active', 'suspended', 'closed')),
  status_reason text,
  -- the business details are a part of the file too: verified like the others
  check_status text not null default 'pending' check (check_status in ('pending', 'verified', 'rejected')),
  check_reason text,
  entered_by uuid,
  checked_by uuid,
  checked_at timestamptz,
  approval_id uuid,                                              -- pending activation request
  activated_by uuid,
  activated_at timestamptz,
  payout_hold boolean not null default false,                    -- set when the bank account changes; Phase 5 honours it
  payout_hold_reason text,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
create index partners_home on partners.partners (home_node_id);
create index partners_search on partners.partners using gin (to_tsvector('simple', legal_name || ' ' || coalesce(trade_name, '') || ' ' || number));

-- ── tax and identity numbers: PAN, GSTIN per state, Udyam ──────────────────────────────────────────────────────
create table partners.tax_ids (
  id uuid primary key,
  partner_id uuid not null references partners.partners (id),
  kind text not null check (kind in ('pan', 'gstin', 'udyam')),
  value text not null check (
    (kind = 'pan' and value ~ '^[A-Z]{5}[0-9]{4}[A-Z]$') or
    (kind = 'gstin' and value ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$') or
    (kind = 'udyam' and value ~ '^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$')),
  check_status text not null default 'pending' check (check_status in ('pending', 'verified', 'rejected')),
  check_reason text,
  entered_by uuid,
  checked_by uuid,
  checked_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index tax_ids_current on partners.tax_ids (partner_id, kind, value) where removed_at is null;

-- ── bank accounts: the number is sealed (AES-256-GCM under GETITALL_SECRET_KEY); only the last four are shown ─────
create table partners.bank_accounts (
  id uuid primary key,
  partner_id uuid not null references partners.partners (id),
  holder_name text not null check (length(holder_name) between 2 and 200),
  ifsc text not null check (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  account_last4 text not null check (account_last4 ~ '^[0-9]{4}$'),
  account_sealed text not null,
  method text not null default 'cancelled_cheque' check (method in ('cancelled_cheque', 'penny_drop')),
  current boolean not null default true,
  check_status text not null default 'pending' check (check_status in ('pending', 'verified', 'rejected')),
  check_reason text,
  entered_by uuid,
  checked_by uuid,
  checked_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index bank_accounts_current on partners.bank_accounts (partner_id) where current;

-- ── documents: licences, certificates and proofs, each with an expiry date where it has one ─────────────────────
create table partners.documents (
  id uuid primary key,
  partner_id uuid not null references partners.partners (id),
  doc_type text not null check (doc_type ~ '^[a-z][a-z0-9_]{1,39}$'),   -- fssai, drug_licence, brand_authorisation, police_check…
  category_id uuid references catalogue.categories (id),                -- the category a licence is for (optional)
  brand_id uuid references catalogue.brands (id),                       -- the brand an authorisation is for
  number text check (length(number) <= 80),
  issued_on date,
  expires_on date,
  file_url text check (file_url ~ '^https://'),
  note text,
  check_status text not null default 'pending' check (check_status in ('pending', 'verified', 'rejected')),
  check_reason text,
  entered_by uuid,
  checked_by uuid,
  checked_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_on is null or issued_on is null or expires_on >= issued_on)
);
create index documents_partner on partners.documents (partner_id) where removed_at is null;
create index documents_expiry on partners.documents (expires_on) where removed_at is null and expires_on is not null;

-- ── a log of every verification decision, append-only ──────────────────────────────────────────────────────────
create table partners.verifications (
  id uuid primary key,
  partner_id uuid not null references partners.partners (id),
  part text not null check (part in ('business', 'tax_id', 'bank_account', 'document', 'category')),
  part_id uuid not null,
  decision text not null check (decision in ('verified', 'rejected')),
  reason text not null,
  decided_by uuid not null,
  decided_at timestamptz not null default now()
);
create index verifications_partner on partners.verifications (partner_id, decided_at desc);
create function partners.verifications_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'partners.verifications is append-only';
end $$;
create trigger verifications_append_only before update or delete on partners.verifications
  for each row execute function partners.verifications_append_only();

-- ── agreements: one text per partner type and version; a partner accepts the published version ────────────────────
create table partners.agreement_versions (
  id uuid primary key,
  partner_type text not null check (partner_type in ('supplier', 'distributor', 'service_company', 'professional', 'centre')),
  version integer not null check (version >= 1),
  title text not null check (length(title) between 2 and 200),
  body text not null check (length(body) between 10 and 100000),
  commission_bp integer check (commission_bp between 0 and 10000),   -- recorded now, used for payouts in Phase 5
  fee_terms text not null default '',
  status text not null default 'draft' check (status in ('draft', 'published', 'retired')),
  published_at timestamptz,
  published_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (partner_type, version)
);
create unique index agreement_versions_published on partners.agreement_versions (partner_type) where status = 'published';

create table partners.acceptances (
  id uuid primary key,
  partner_id uuid not null references partners.partners (id),
  agreement_version_id uuid not null references partners.agreement_versions (id),
  accepted_by uuid not null,                                      -- the person who accepted
  on_behalf boolean not null default false,                       -- staff recorded a signed paper copy
  ip text,
  user_agent text,
  accepted_at timestamptz not null default now(),
  unique (partner_id, agreement_version_id)
);

-- ── partner staff: people who work for the partner, with their role there ────────────────────────────────────────
create table partners.staff (
  id uuid primary key,
  partner_id uuid not null references partners.partners (id),
  person_id uuid not null references identity.persons (id),
  role text not null check (role in ('owner', 'catalogue_manager', 'accounts', 'technician')),
  status text not null default 'active' check (status in ('active', 'removed')),
  created_at timestamptz not null default now(),
  created_by uuid
);
create unique index staff_active on partners.staff (partner_id, person_id, role) where status = 'active';
create index staff_person on partners.staff (person_id) where status = 'active';

-- ── categories a partner may sell or serve in, approved by a verifier ────────────────────────────────────────────
create table partners.categories (
  id uuid primary key,
  partner_id uuid not null references partners.partners (id),
  category_id uuid not null references catalogue.categories (id),
  status text not null default 'requested' check (status in ('requested', 'approved', 'rejected', 'removed')),
  reason text,
  requested_by uuid,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index partner_categories_current on partners.categories (partner_id, category_id) where status in ('requested', 'approved');

-- ── coverage: the places (and optionally pincodes) a partner sells to or serves ──────────────────────────────────
create table partners.coverage (
  id uuid primary key,
  partner_id uuid not null references partners.partners (id),
  node_id uuid not null references geography.nodes (id),
  pincodes text[] not null default '{}',                          -- empty: the whole place
  status text not null default 'active' check (status in ('active', 'removed')),
  created_at timestamptz not null default now(),
  created_by uuid
);
create unique index coverage_active on partners.coverage (partner_id, node_id) where status = 'active';

-- ── offers: a partner offers a catalogue item, at their price list, with their minimum and lead time ──────────────
create table partners.offers (
  id uuid primary key,
  partner_id uuid not null references partners.partners (id),
  item_id uuid not null references catalogue.items (id),
  node_id uuid references geography.nodes (id),                   -- null: everywhere the partner covers
  price_list_id uuid references pricing.price_lists (id),         -- null: price on request
  min_order_qty integer not null default 1 check (min_order_qty between 1 and 1000000),
  lead_time_hours integer check (lead_time_hours between 0 and 8760),
  note text,
  status text not null default 'active' check (status in ('active', 'paused', 'retired')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
create unique index offers_current on partners.offers (partner_id, item_id, coalesce(node_id, '00000000-0000-0000-0000-000000000000'::uuid)) where status <> 'retired';
create index offers_item on partners.offers (item_id) where status = 'active';

-- Partner price lists and brand owners now point at real partners.
alter table pricing.price_lists add constraint price_lists_seller foreign key (seller_id) references partners.partners (id);
alter table catalogue.brands add constraint brands_owner_partner foreign key (owner_partner_id) references partners.partners (id);

-- ── permissions and roles (changeable by admins afterwards) ─────────────────────────────────────────────────
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000201', '0190f000-0000-7000-8000-000000000202']::uuid[]) r,
  unnest(array['partners:read', 'partners:manage', 'partners:verify', 'partners:approve', 'partners:agreements']) p
on conflict do nothing;
insert into identity.role_permissions (role_id, permission)
select r, 'partners:read' from unnest(array['0190f000-0000-7000-8000-000000000203', '0190f000-0000-7000-8000-000000000204', '0190f000-0000-7000-8000-000000000205']::uuid[]) r
on conflict do nothing;

insert into identity.roles (id, department_id, code, name, level) values
  ('0190f000-0000-7000-8000-000000000210', '0190f000-0000-7000-8000-000000000106', 'partner_onboarding_officer', 'Partner onboarding officer', 'L2'),
  ('0190f000-0000-7000-8000-000000000211', '0190f000-0000-7000-8000-000000000106', 'partner_approver', 'Partner approver', 'L3')
on conflict do nothing;
insert into identity.role_permissions (role_id, permission) values
  ('0190f000-0000-7000-8000-000000000210', 'partners:read'),
  ('0190f000-0000-7000-8000-000000000210', 'partners:manage'),
  ('0190f000-0000-7000-8000-000000000210', 'partners:verify'),
  ('0190f000-0000-7000-8000-000000000210', 'catalogue:read'),
  ('0190f000-0000-7000-8000-000000000210', 'pricing:read'),
  ('0190f000-0000-7000-8000-000000000210', 'identity:people:read'),
  ('0190f000-0000-7000-8000-000000000211', 'partners:read'),
  ('0190f000-0000-7000-8000-000000000211', 'partners:approve'),
  ('0190f000-0000-7000-8000-000000000211', 'catalogue:read'),
  ('0190f000-0000-7000-8000-000000000211', 'approvals:read'),
  ('0190f000-0000-7000-8000-000000000211', 'approvals:decide')
on conflict do nothing;
