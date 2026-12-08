-- 007 · Academy, assortments, AMC templates and bulk imports (0.25.0, Build Phase 2, last release). Training modules
-- and short tests per skill whose pass grants the skill a service needs; named assortments of items that can limit
-- what an account or buyer group may buy; annual maintenance contract templates; checked bulk imports of products
-- with a dry run, one batch per import and revert. Only the academy module writes `academy`; only the imports module
-- writes `imports`; assortments and AMC templates belong to the catalogue. Additive only.

create schema academy;
create schema imports;

-- ── academy: modules and tests per skill; attempts; who holds which skill ──────────────────────────────────────
create table academy.modules (
  id uuid primary key,
  skill_id uuid not null references catalogue.skills (id),
  title text not null check (length(title) between 2 and 200),
  body text not null default '',                                  -- the lesson: text, steps, links to videos
  video_url text check (video_url ~ '^https://'),
  sort_order integer not null default 0,
  status text not null default 'active' check (status in ('active', 'retired')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now()
);
create index modules_skill on academy.modules (skill_id);

create table academy.tests (
  id uuid primary key,
  skill_id uuid not null references catalogue.skills (id),
  title text not null check (length(title) between 2 and 200),
  questions jsonb not null,                                       -- [{ text, options[], answer }]: answer is the option index
  pass_mark_pct integer not null default 80 check (pass_mark_pct between 1 and 100),
  status text not null default 'active' check (status in ('active', 'retired')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now()
);
create index tests_skill on academy.tests (skill_id);

create table academy.attempts (
  id uuid primary key,
  test_id uuid not null references academy.tests (id),
  test_version integer not null,
  person_id uuid not null references identity.persons (id),
  answers jsonb not null,
  score_pct integer not null check (score_pct between 0 and 100),
  passed boolean not null,
  created_at timestamptz not null default now()
);
create index attempts_person on academy.attempts (person_id, created_at desc);

create table academy.skill_grants (
  id uuid primary key,
  person_id uuid not null references identity.persons (id),
  skill_id uuid not null references catalogue.skills (id),
  source text not null check (source in ('test', 'trainer')),
  attempt_id uuid references academy.attempts (id),
  note text,
  expires_on date,
  granted_by uuid,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid,
  revoke_reason text
);
create unique index skill_grants_current on academy.skill_grants (person_id, skill_id) where revoked_at is null;

-- ── catalogue: assortments (named lists of items) and who they apply to ─────────────────────────────────────────
create table catalogue.assortments (
  id uuid primary key,
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
  name text not null check (length(name) between 1 and 120),
  description text not null default '',
  status text not null default 'active' check (status in ('active', 'retired')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now()
);
create table catalogue.assortment_items (
  assortment_id uuid not null references catalogue.assortments (id),
  item_id uuid not null references catalogue.items (id),
  added_at timestamptz not null default now(),
  added_by uuid,
  primary key (assortment_id, item_id)
);
create table catalogue.assortment_targets (
  id uuid primary key,
  assortment_id uuid not null references catalogue.assortments (id),
  target_type text not null check (target_type in ('organisation', 'group')),
  target_id uuid not null,                                        -- accounts.organisations or accounts.buyer_groups
  restrict_to boolean not null default true,                      -- the buyer may buy only items in its assortments
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (assortment_id, target_type, target_id)
);
create index assortment_targets_target on catalogue.assortment_targets (target_type, target_id);

-- ── catalogue: annual maintenance contract templates (sold and scheduled from Phase 4) ──────────────────────────
create table catalogue.amc_templates (
  id uuid primary key,
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
  name text not null check (length(name) between 1 and 200),
  description text not null default '',
  service_item_ids uuid[] not null default '{}',                  -- the services the contract covers
  visits_per_year integer not null check (visits_per_year between 0 and 365),
  response_hours integer check (response_hours between 1 and 720),
  parts text not null default 'charged' check (parts in ('included', 'charged', 'listed')),
  parts_note text not null default '',
  price_year_paise bigint check (price_year_paise >= 0),
  price_month_paise bigint check (price_month_paise >= 0),
  per_site boolean not null default true,
  buyer_types text[] not null default '{retail,business,institution}',
  status text not null default 'draft' check (status in ('draft', 'active', 'retired')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (buyer_types <@ array['retail', 'business', 'institution'])
);

-- A never-published item that an import added can be retired when the import is reverted.
do $$
declare name text;
begin
  select conname into name from pg_constraint
   where conrelid = 'catalogue.items'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%version > 0%';
  if name is not null then execute format('alter table catalogue.items drop constraint %I', name); end if;
end $$;
alter table catalogue.items add constraint items_published_or_draft check (status in ('draft', 'retired') or version > 0);

-- ── imports: one batch per file; every row with its errors, what it did and what it replaced ───────────────────
create sequence imports.batch_numbers start 1001;
create table imports.batches (
  id uuid primary key,
  number text not null unique,                                    -- IMP-1001
  kind text not null check (kind in ('products')),
  mode text not null check (mode in ('add', 'update', 'add_update')),
  category_id uuid not null references catalogue.categories (id), -- the template the file follows
  columns text[] not null,                                        -- the file's header, in order
  file_name text not null default '',
  status text not null default 'checked' check (status in ('checked', 'applied', 'reverted')),
  row_count integer not null,
  error_count integer not null,
  item_count integer not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  applied_at timestamptz,
  applied_by uuid,
  approval_id uuid,                                               -- when a second person must approve the import
  reverted_at timestamptz,
  reverted_by uuid,
  revert_reason text
);
create index batches_created on imports.batches (created_at desc);
create table imports.rows (
  batch_id uuid not null references imports.batches (id),
  row_no integer not null,                                        -- 1 = the first data row
  data jsonb not null,
  errors jsonb not null default '[]',
  item_code text,
  primary key (batch_id, row_no)
);
create table imports.items (
  batch_id uuid not null references imports.batches (id),
  item_id uuid not null,
  action text not null check (action in ('added', 'updated')),
  before jsonb,                                                   -- the published listing and draft before an update
  after jsonb,                                                    -- the listing as the import left it (to tell a later change)
  after_version integer not null,
  approval_id uuid,
  primary key (batch_id, item_id)
);

-- ── permissions and roles (changeable by admins afterwards) ─────────────────────────────────────────────────
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000201', '0190f000-0000-7000-8000-000000000202']::uuid[]) r,
  unnest(array['academy:read', 'academy:manage', 'catalogue:import']) p
on conflict do nothing;
insert into identity.role_permissions (role_id, permission)
select r, 'academy:read' from unnest(array['0190f000-0000-7000-8000-000000000205', '0190f000-0000-7000-8000-000000000210']::uuid[]) r
on conflict do nothing;
insert into identity.role_permissions (role_id, permission)
values ('0190f000-0000-7000-8000-000000000206', 'catalogue:import') on conflict do nothing;

insert into identity.roles (id, department_id, code, name, level) values
  ('0190f000-0000-7000-8000-000000000212', '0190f000-0000-7000-8000-000000000107', 'trainer', 'Trainer', 'L2')
on conflict do nothing;
insert into identity.role_permissions (role_id, permission) values
  ('0190f000-0000-7000-8000-000000000212', 'academy:read'),
  ('0190f000-0000-7000-8000-000000000212', 'academy:manage'),
  ('0190f000-0000-7000-8000-000000000212', 'catalogue:read'),
  ('0190f000-0000-7000-8000-000000000212', 'partners:read')
on conflict do nothing;
