-- 005 · Pricing and buyer accounts (0.23.0, Build Phase 2): business and institution accounts with sites, GSTINs,
-- people, buying rules, agreements and payment terms; buyer groups; price lists by buyer and place with volume
-- breaks, rules that generate lines, price history, and quotes. Only the accounts module writes `accounts`; only
-- the pricing module writes `pricing`. Additive only.

create schema accounts;
create schema pricing;

-- ── accounts: a business or an institution that buys, with its sites and people ─────────────────────────────────
create table accounts.organisations (
  id uuid primary key,
  buyer_type text not null check (buyer_type in ('business', 'institution')),
  type text not null check (type in ('shop', 'salon', 'clinic', 'office', 'restaurant', 'school', 'college', 'hospital', 'hotel',
                                     'apartment_association', 'corporate', 'government', 'ngo', 'other')),
  legal_name text not null check (length(legal_name) between 2 and 200),
  trade_name text,
  pan text check (pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  home_node_id uuid not null references geography.nodes (id),   -- the place that looks after the account (scope)
  status text not null default 'pending' check (status in ('pending', 'active', 'suspended', 'closed')),
  approval_id uuid,                                              -- pending activation request
  verification_note text,                                        -- what the checker verified (manual KYC adapter)
  verified_by uuid,
  verified_at timestamptz,
  payment_terms jsonb not null default '{"method": "prepaid"}',  -- recorded only; credit waits for Phase 5
  buying_rules jsonb not null default '{}',                      -- recorded and shown; enforced at checkout (Phase 3)
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
create index organisations_home on accounts.organisations (home_node_id);

create table accounts.sites (
  id uuid primary key,
  organisation_id uuid not null references accounts.organisations (id),
  name text not null check (length(name) between 1 and 120),
  address text not null check (length(address) between 5 and 500),
  pincode text check (pincode ~ '^[1-9][0-9]{5}$'),
  area_node_id uuid references geography.nodes (id),            -- resolved from the pincode when it is served
  gstin text check (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  uses text not null default 'both' check (uses in ('billing', 'shipping', 'both')),
  status text not null default 'active' check (status in ('active', 'closed')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index sites_organisation on accounts.sites (organisation_id);

create table accounts.members (
  id uuid primary key,
  organisation_id uuid not null references accounts.organisations (id),
  person_id uuid not null references identity.persons (id),
  role text not null check (role in ('admin', 'buyer', 'approver', 'finance', 'site_manager')),
  site_ids uuid[] not null default '{}',                         -- empty: every site
  status text not null default 'active' check (status in ('active', 'removed')),
  created_at timestamptz not null default now(),
  created_by uuid
);
create unique index members_active on accounts.members (organisation_id, person_id, role) where status = 'active';
create index members_person on accounts.members (person_id) where status = 'active';

create table accounts.agreements (
  id uuid primary key,
  organisation_id uuid not null references accounts.organisations (id),
  kind text not null check (kind in ('agreement', 'purchase_order', 'rate_contract')),
  reference text not null check (length(reference) between 1 and 120),
  valid_from date,
  valid_to date,
  document_url text check (document_url ~ '^https://'),
  note text,
  status text not null default 'active' check (status in ('active', 'ended')),
  created_at timestamptz not null default now(),
  created_by uuid,
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);

-- ── buyer groups: named sets of people and organisations that price lists can target ─────────────────────────
create table accounts.buyer_groups (
  id uuid primary key,
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
  name text not null check (length(name) between 1 and 120),
  description text not null default '',
  status text not null default 'active' check (status in ('active', 'retired')),
  version integer not null default 1,
  created_at timestamptz not null default now()
);
create table accounts.group_members (
  group_id uuid not null references accounts.buyer_groups (id),
  subject_type text not null check (subject_type in ('person', 'organisation')),
  subject_id uuid not null,
  added_at timestamptz not null default now(),
  added_by uuid,
  primary key (group_id, subject_type, subject_id)
);
create index group_members_subject on accounts.group_members (subject_type, subject_id);

-- ── pricing: price lists, their lines, rules, history and quotes ─────────────────────────────────────────────
create table pricing.price_lists (
  id uuid primary key,
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
  name text not null check (length(name) between 1 and 120),
  target_type text not null check (target_type in ('everyone', 'buyer_type', 'group', 'organisation')),
  target_buyer_type text check (target_buyer_type in ('retail', 'business', 'institution')),
  target_group_id uuid references accounts.buyer_groups (id),
  target_organisation_id uuid references accounts.organisations (id),
  node_id uuid references geography.nodes (id),                   -- null: the whole platform
  seller_id uuid,                                                -- null: GETITALL; partner offers from 0.24.0
  includes_gst boolean not null default true,
  valid_from timestamptz,
  valid_to timestamptz,
  status text not null default 'draft' check (status in ('draft', 'active', 'retired')),
  note text,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check ((target_type = 'buyer_type') = (target_buyer_type is not null)),
  check ((target_type = 'group') = (target_group_id is not null)),
  check ((target_type = 'organisation') = (target_organisation_id is not null)),
  check (valid_to is null or valid_from is null or valid_to > valid_from)
);
create index price_lists_lookup on pricing.price_lists (status, target_type);

create table pricing.price_rules (
  id uuid primary key,
  name text not null check (length(name) between 1 and 120),
  source_list_id uuid not null references pricing.price_lists (id),
  target_list_id uuid not null references pricing.price_lists (id),
  adjustment_bp integer not null check (adjustment_bp between -9000 and 10000),   -- -800 = 8% below the source
  rounding text not null default 'none' check (rounding in ('none', 'rupee', 'nine')),
  status text not null default 'active' check (status in ('active', 'retired')),
  last_applied_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  check (source_list_id <> target_list_id)
);

create table pricing.price_lines (
  id uuid primary key,
  list_id uuid not null references pricing.price_lists (id),
  variant_id uuid not null references catalogue.variants (id),   -- a product variant or a service option
  pack_id uuid references catalogue.packs (id),                  -- null: any pack of the variant (per unit of the pack)
  price_paise bigint not null check (price_paise > 0),
  strike_paise bigint check (strike_paise > 0),                  -- shown struck through ("was")
  breaks jsonb not null default '[]',                            -- [{ "minQty": 10, "pricePaise": 9500 }] ascending
  min_qty integer not null default 1 check (min_qty >= 1),
  max_qty integer check (max_qty >= 1),
  step_qty integer not null default 1 check (step_qty >= 1),
  source text not null default 'manual' check (source in ('manual', 'rule')),
  rule_id uuid references pricing.price_rules (id),
  status text not null default 'active' check (status in ('active', 'retired')),
  approval_id uuid,                                              -- a pending change that needs a second person
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (max_qty is null or max_qty >= min_qty)
);
create unique index price_lines_one on pricing.price_lines (list_id, variant_id, coalesce(pack_id, '00000000-0000-0000-0000-000000000000'::uuid)) where status = 'active';
create index price_lines_variant on pricing.price_lines (variant_id) where status = 'active';

-- Every price a line ever had, so any past price can be shown and explained. Append-only.
create table pricing.price_history (
  id uuid primary key,
  line_id uuid not null references pricing.price_lines (id),
  list_id uuid not null,
  variant_id uuid not null,
  pack_id uuid,
  price_paise bigint,
  breaks jsonb,
  status text not null,
  change text not null,                                          -- created, changed, generated, retired
  approval_id uuid,
  changed_by uuid,
  changed_at timestamptz not null default now()
);
create index price_history_line on pricing.price_history (line_id, changed_at desc);
create function pricing.history_is_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'pricing.price_history is append-only';
end $$;
create trigger price_history_append_only before update or delete on pricing.price_history
  for each row execute function pricing.history_is_append_only();

create sequence pricing.quote_numbers start 1001;
create table pricing.quotes (
  id uuid primary key,
  number text not null unique,                                   -- Q-1001
  organisation_id uuid references accounts.organisations (id),
  person_id uuid references identity.persons (id),               -- a retail buyer, or the institution's contact
  node_id uuid references geography.nodes (id),                  -- where the goods or service are needed
  title text not null check (length(title) between 1 and 200),
  status text not null default 'draft' check (status in ('draft', 'pending_approval', 'sent', 'accepted', 'rejected', 'expired', 'cancelled')),
  valid_until date,
  terms text not null default '',
  accepted_option text check (accepted_option in ('single', 'good', 'better', 'best')),
  accepted_at timestamptz,
  approval_id uuid,
  max_discount_bp integer not null default 0,                    -- largest discount against the list price, for approval
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (organisation_id is not null or person_id is not null)
);
create table pricing.quote_lines (
  id uuid primary key,
  quote_id uuid not null references pricing.quotes (id),
  option text not null default 'single' check (option in ('single', 'good', 'better', 'best')),
  variant_id uuid references catalogue.variants (id),             -- null: a free-text line
  pack_id uuid references catalogue.packs (id),
  description text not null check (length(description) between 1 and 300),
  quantity integer not null check (quantity between 1 and 1000000),
  list_price_paise bigint,                                       -- the price the rules gave when the line was added
  price_paise bigint not null check (price_paise >= 0),          -- unit price offered, same GST basis as includes_gst
  includes_gst boolean not null default true,
  gst_rate_bp integer check (gst_rate_bp between 0 and 2800),
  sort_order integer not null default 0
);
create index quote_lines_quote on pricing.quote_lines (quote_id);

-- ── permissions and roles (changeable by admins afterwards) ─────────────────────────────────────────────────
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000201', '0190f000-0000-7000-8000-000000000202']::uuid[]) r,
  unnest(array['pricing:read', 'pricing:manage', 'pricing:quotes', 'accounts:read', 'accounts:manage', 'accounts:verify']) p
on conflict do nothing;
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000203', '0190f000-0000-7000-8000-000000000204', '0190f000-0000-7000-8000-000000000205']::uuid[]) r,
  unnest(array['pricing:read', 'accounts:read']) p
on conflict do nothing;

insert into identity.roles (id, department_id, code, name, level) values
  ('0190f000-0000-7000-8000-000000000208', '0190f000-0000-7000-8000-000000000104', 'pricing_manager', 'Pricing manager', 'L3'),
  ('0190f000-0000-7000-8000-000000000209', '0190f000-0000-7000-8000-000000000117', 'institutional_sales', 'Institutional sales', 'L2')
on conflict do nothing;
insert into identity.role_permissions (role_id, permission) values
  ('0190f000-0000-7000-8000-000000000208', 'pricing:read'),
  ('0190f000-0000-7000-8000-000000000208', 'pricing:manage'),
  ('0190f000-0000-7000-8000-000000000208', 'catalogue:read'),
  ('0190f000-0000-7000-8000-000000000208', 'accounts:read'),
  ('0190f000-0000-7000-8000-000000000208', 'approvals:read'),
  ('0190f000-0000-7000-8000-000000000208', 'approvals:decide'),
  ('0190f000-0000-7000-8000-000000000209', 'pricing:read'),
  ('0190f000-0000-7000-8000-000000000209', 'pricing:quotes'),
  ('0190f000-0000-7000-8000-000000000209', 'catalogue:read'),
  ('0190f000-0000-7000-8000-000000000209', 'accounts:read'),
  ('0190f000-0000-7000-8000-000000000209', 'accounts:manage')
on conflict do nothing;
