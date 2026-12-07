-- 004 · Catalogue core (0.22.0, Build Phase 2): one category tree for products and services, attributes per
-- category, brands, skills, items (products and services) with variants, packs and add-ons, publishing through
-- review, and availability switches per place. Only the catalogue module writes this schema. Additive only.

create schema catalogue;

-- ── categories: one tree; a category is for products, services or both ─────────────────────────────────────────
create table catalogue.categories (
  id uuid primary key,
  parent_id uuid references catalogue.categories (id),
  path uuid[] not null,                -- ancestors from the root down to this category, inclusive
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
  name text not null check (length(name) between 1 and 120),
  description text not null default '',
  kind text not null check (kind in ('product', 'service', 'both')),
  hsn_sac text check (hsn_sac ~ '^[0-9]{4,8}$'),           -- default HSN (goods) or SAC (services) code
  gst_rate_bp integer check (gst_rate_bp between 0 and 2800),  -- default GST rate in basis points (1800 = 18%)
  packaged_goods boolean not null default false,          -- legal metrology fields required on its products
  return_days integer check (return_days between 0 and 365),
  buyer_types text[] not null default '{retail,business,institution}',
  required_documents text[] not null default '{}',        -- licences a seller must hold (FSSAI, BIS, drug licence)
  sort_order integer not null default 0,
  status text not null default 'active' check (status in ('active', 'retired')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (buyer_types <@ array['retail', 'business', 'institution'])
);
create index categories_parent on catalogue.categories (parent_id);
create index categories_path on catalogue.categories using gin (path);

-- ── attributes: defined on a category, inherited by every category below it ───────────────────────────────────────
create table catalogue.attributes (
  id uuid primary key,
  category_id uuid not null references catalogue.categories (id),
  code text not null check (code ~ '^[a-z][a-z0-9_]{0,39}$'),
  name text not null check (length(name) between 1 and 80),
  type text not null check (type in ('text', 'number', 'choice', 'boolean', 'date')),
  unit text,
  options text[] not null default '{}',
  required boolean not null default false,
  shown boolean not null default true,      -- shown to customers
  filter boolean not null default false,    -- used as a filter in search
  variant boolean not null default false,   -- makes variants (size, colour, tonnage)
  sort_order integer not null default 0,
  status text not null default 'active' check (status in ('active', 'retired')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (category_id, code),
  check (type = 'choice' or cardinality(options) = 0)
);

create table catalogue.brands (
  id uuid primary key,
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
  name text not null check (length(name) between 1 and 120),
  authorised_sellers_only boolean not null default false,   -- only its authorised distributors may offer it (0.24.0)
  owner_partner_id uuid,                                       -- the supplier that owns the brand (0.24.0)
  status text not null default 'active' check (status in ('active', 'retired')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table catalogue.skills (
  id uuid primary key,
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
  name text not null check (length(name) between 1 and 120),
  description text not null default '',
  status text not null default 'active' check (status in ('active', 'retired')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ── items: a product or a service. Published content lives in the columns and child tables; edits wait in draft ──
create table catalogue.items (
  id uuid primary key,
  kind text not null check (kind in ('product', 'service')),
  category_id uuid not null references catalogue.categories (id),
  brand_id uuid references catalogue.brands (id),
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,79}$'),
  name text not null check (length(name) between 1 and 200),
  status text not null default 'draft' check (status in ('draft', 'live', 'paused', 'retired')),
  content jsonb not null default '{}',     -- published: description, attributes, legal, media, tax, service details
  draft jsonb,                             -- the working copy; null when there are no unpublished edits
  draft_state text check (draft_state in ('editing', 'in_review')),
  approval_id uuid,                        -- the review request while in_review
  version integer not null default 0,      -- published version; 0 = never published
  published_at timestamptz,
  published_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check ((draft is null) = (draft_state is null)),
  check (status = 'draft' or version > 0)
);
create index items_category on catalogue.items (category_id);
create index items_search on catalogue.items using gin (to_tsvector('simple', name || ' ' || code));

-- Variants of a product (size, colour) or options of a service (1 ton, 1.5 ton): the thing a price attaches to.
create table catalogue.variants (
  id uuid primary key,
  item_id uuid not null references catalogue.items (id),
  code text not null check (code ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  name text not null check (length(name) between 1 and 120),
  attributes jsonb not null default '{}',
  barcode text check (barcode ~ '^[0-9]{8,14}$'),
  mrp_paise bigint check (mrp_paise >= 0),
  net_quantity numeric(12, 3) check (net_quantity > 0),
  net_unit text,
  weight_grams integer check (weight_grams > 0),
  length_mm integer check (length_mm > 0),
  width_mm integer check (width_mm > 0),
  height_mm integer check (height_mm > 0),
  duration_minutes integer check (duration_minutes between 1 and 10080),
  sort_order integer not null default 0,
  status text not null default 'active' check (status in ('active', 'retired'))
);
create index variants_item on catalogue.variants (item_id);
create unique index variants_code on catalogue.variants (item_id, code) where status = 'active';

-- How a variant is sold: single, case of 6. Buyer types and quantity rules per pack.
create table catalogue.packs (
  id uuid primary key,
  variant_id uuid not null references catalogue.variants (id),
  code text not null check (code ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  name text not null check (length(name) between 1 and 80),
  units integer not null check (units >= 1),
  buyer_types text[] not null default '{retail,business,institution}',
  min_qty integer not null default 1 check (min_qty >= 1),
  max_qty integer check (max_qty >= 1),
  step_qty integer not null default 1 check (step_qty >= 1),
  status text not null default 'active' check (status in ('active', 'retired')),
  check (buyer_types <@ array['retail', 'business', 'institution']),
  check (max_qty is null or max_qty >= min_qty)
);
create index packs_variant on catalogue.packs (variant_id);
create unique index packs_code on catalogue.packs (variant_id, code) where status = 'active';

-- Extras added to a service (gas top-up, stand fitting), optionally a product used as a part.
create table catalogue.addons (
  id uuid primary key,
  item_id uuid not null references catalogue.items (id),
  code text not null check (code ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  name text not null check (length(name) between 1 and 120),
  duration_minutes integer check (duration_minutes between 0 and 10080),
  part_variant_id uuid references catalogue.variants (id),
  sort_order integer not null default 0,
  status text not null default 'active' check (status in ('active', 'retired'))
);
create index addons_item on catalogue.addons (item_id);
create unique index addons_code on catalogue.addons (item_id, code) where status = 'active';

-- ── availability: what may be offered where. Rows are a timeline like settings: the latest row per subject and
-- place decides; the most specific place wins; with no row anywhere, a subject is off. ─────────────────────────────
create table catalogue.availability (
  id uuid primary key,
  subject_type text not null check (subject_type in ('category', 'item')),
  subject_id uuid not null,
  node_id uuid,                        -- geography node; null = whole platform
  kind text not null check (kind in ('on', 'off', 'inherit')),
  buyer_types text[],                  -- null = every buyer type the category allows
  valid_from timestamptz,
  valid_to timestamptz,
  note text,
  created_at timestamptz not null default now(),
  created_by uuid,
  check (buyer_types is null or buyer_types <@ array['retail', 'business', 'institution']),
  check (valid_to is null or valid_from is null or valid_to > valid_from)
);
create index availability_lookup on catalogue.availability (subject_type, subject_id, node_id, created_at desc);

-- ── permissions on the seeded roles (changeable by admins afterwards) ─────────────────────────────────────────────
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000201', '0190f000-0000-7000-8000-000000000202']::uuid[]) r,
  unnest(array['catalogue:read', 'catalogue:manage', 'catalogue:review', 'catalogue:availability']) p
on conflict do nothing;
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000203', '0190f000-0000-7000-8000-000000000204']::uuid[]) r,
  unnest(array['catalogue:read', 'catalogue:availability']) p
on conflict do nothing;
insert into identity.role_permissions (role_id, permission)
values ('0190f000-0000-7000-8000-000000000205', 'catalogue:read') on conflict do nothing;

insert into identity.roles (id, department_id, code, name, level) values
  ('0190f000-0000-7000-8000-000000000206', '0190f000-0000-7000-8000-000000000116', 'catalogue_manager', 'Catalogue manager', 'L2'),
  ('0190f000-0000-7000-8000-000000000207', '0190f000-0000-7000-8000-000000000116', 'catalogue_reviewer', 'Catalogue reviewer', 'L3')
on conflict do nothing;
insert into identity.role_permissions (role_id, permission) values
  ('0190f000-0000-7000-8000-000000000206', 'catalogue:read'),
  ('0190f000-0000-7000-8000-000000000206', 'catalogue:manage'),
  ('0190f000-0000-7000-8000-000000000207', 'catalogue:read'),
  ('0190f000-0000-7000-8000-000000000207', 'catalogue:review'),
  ('0190f000-0000-7000-8000-000000000207', 'approvals:read'),
  ('0190f000-0000-7000-8000-000000000207', 'approvals:decide')
on conflict do nothing;
