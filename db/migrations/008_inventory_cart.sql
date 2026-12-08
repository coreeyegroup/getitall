-- 008 · Stock and cart (0.26.0, Build Phase 3, first release). Stock locations of GETITALL and of partners, an
-- append-only stock ledger with the current level kept beside it in the same transaction, reservations that hold
-- stock for a checkout, and the shopping cart of a person (optionally buying for a business or institution account).
-- Only the inventory module writes `inventory`; only the cart module writes `cart`. Additive only.

create schema inventory;
create schema cart;

-- ── stock locations: a warehouse, dark store, shop or partner store that holds stock ──────────────────────────────
create table inventory.locations (
  id uuid primary key,
  code text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
  name text not null check (length(name) between 2 and 120),
  kind text not null check (kind in ('warehouse', 'dark_store', 'shop', 'partner_store', 'supplier')),
  partner_id uuid references partners.partners (id),             -- null: GETITALL's own stock
  node_id uuid not null references geography.nodes (id),         -- where it is; it serves every place below it
  serves_node_ids uuid[] not null default '{}',                  -- other places it also ships to
  address text check (length(address) between 5 and 500),
  pincode text check (pincode ~ '^[1-9][0-9]{5}$'),
  priority integer not null default 100 check (priority between 1 and 1000), -- lower ships first among equals
  status text not null default 'active' check (status in ('active', 'paused', 'closed')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
create index locations_partner on inventory.locations (partner_id);
create index locations_node on inventory.locations (node_id);

-- ── the stock ledger: every change of stock, never edited ─────────────────────────────────────────────────────────
create table inventory.movements (
  id uuid primary key,
  location_id uuid not null references inventory.locations (id),
  variant_id uuid not null references catalogue.variants (id),
  kind text not null check (kind in ('receive', 'adjust', 'write_off', 'reserve', 'release', 'dispatch', 'return')),
  on_hand_delta integer not null,
  reserved_delta integer not null,
  on_hand_after integer not null,
  reserved_after integer not null,
  reason text,
  ref_type text,                                                   -- checkout, order, shipment, return, approval
  ref_id uuid,
  actor_id uuid,
  approval_id uuid,
  at timestamptz not null default now()
);
create index movements_stock on inventory.movements (location_id, variant_id, at desc);
create index movements_ref on inventory.movements (ref_type, ref_id);
create function inventory.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'inventory.movements is append-only';
end $$;
create trigger movements_append_only before update or delete on inventory.movements
  for each row execute function inventory.refuse_change();
create trigger movements_no_truncate before truncate on inventory.movements
  for each statement execute function inventory.refuse_change();

-- ── the current level per location and variant: written only together with a movement ──────────────────────────
create table inventory.levels (
  location_id uuid not null references inventory.locations (id),
  variant_id uuid not null references catalogue.variants (id),
  on_hand integer not null default 0 check (on_hand >= 0),
  reserved integer not null default 0 check (reserved >= 0),
  reorder_level integer check (reorder_level >= 0),
  updated_at timestamptz not null default now(),
  primary key (location_id, variant_id),
  check (reserved <= on_hand)
);
create index levels_variant on inventory.levels (variant_id);

-- ── reservations: stock held for a checkout until it is paid, dispatched or released ─────────────────────────────
create table inventory.reservations (
  id uuid primary key,
  location_id uuid not null references inventory.locations (id),
  variant_id uuid not null references catalogue.variants (id),
  units integer not null check (units > 0),
  ref_type text not null,
  ref_id uuid not null,
  status text not null default 'held' check (status in ('held', 'released', 'dispatched')),
  expires_at timestamptz,                                          -- null: held until dispatched or released
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create index reservations_ref on inventory.reservations (ref_type, ref_id);
create index reservations_expiry on inventory.reservations (expires_at) where status = 'held';

-- ── the cart: one open cart per person and account, lines of variants and packs ─────────────────────────────────
create table cart.carts (
  id uuid primary key,
  person_id uuid not null references identity.persons (id),
  organisation_id uuid references accounts.organisations (id),    -- buying for an account; null: for themselves
  node_id uuid references geography.nodes (id),                    -- where it is delivered (an area)
  pincode text check (pincode ~ '^[1-9][0-9]{5}$'),
  status text not null default 'open' check (status in ('open', 'checked_out', 'abandoned')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index carts_open on cart.carts (person_id, coalesce(organisation_id, '00000000-0000-0000-0000-000000000000'::uuid)) where status = 'open';

create table cart.lines (
  id uuid primary key,
  cart_id uuid not null references cart.carts (id),
  variant_id uuid not null references catalogue.variants (id),
  pack_id uuid references catalogue.packs (id),
  quantity integer not null check (quantity between 1 and 100000),
  added_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index lines_unique on cart.lines (cart_id, variant_id, coalesce(pack_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ── permissions and roles (changeable by admins afterwards) ─────────────────────────────────────────────────
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000201', '0190f000-0000-7000-8000-000000000202']::uuid[]) r,
  unnest(array['inventory:read', 'inventory:manage']) p
on conflict do nothing;
insert into identity.role_permissions (role_id, permission)
select r, 'inventory:read' from unnest(array['0190f000-0000-7000-8000-000000000203', '0190f000-0000-7000-8000-000000000204', '0190f000-0000-7000-8000-000000000205']::uuid[]) r
on conflict do nothing;

insert into identity.roles (id, department_id, code, name, level) values
  ('0190f000-0000-7000-8000-000000000213', '0190f000-0000-7000-8000-000000000108', 'stock_controller', 'Stock controller', 'L2')
on conflict do nothing;
insert into identity.role_permissions (role_id, permission) values
  ('0190f000-0000-7000-8000-000000000213', 'inventory:read'),
  ('0190f000-0000-7000-8000-000000000213', 'inventory:manage'),
  ('0190f000-0000-7000-8000-000000000213', 'catalogue:read'),
  ('0190f000-0000-7000-8000-000000000213', 'partners:read')
on conflict do nothing;
