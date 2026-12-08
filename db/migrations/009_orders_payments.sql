-- 009 · Checkout, orders and payments (0.27.0, Build Phase 3). A checkout turns a cart into one order per seller,
-- each line frozen with the price, tax and seller the resolver gave at that moment, and holds the stock while the
-- customer pays. One payment covers the checkout: online through a gateway behind one adapter, or cash on delivery.
-- Gateway webhooks are stored once each; money is an append-only ledger. Only the orders module writes `orders`; only
-- the payments module writes `payments`. Additive only.

create schema orders;
create schema payments;

create sequence orders.checkout_numbers start 100001;
create sequence orders.order_numbers start 100001;

-- ── checkouts: one payment for one or more orders ───────────────────────────────────────────────────────────────
create table orders.checkouts (
  id uuid primary key,
  number text not null unique,                                   -- CO-100001
  person_id uuid not null references identity.persons (id),
  organisation_id uuid references accounts.organisations (id),
  cart_id uuid not null references cart.carts (id),
  node_id uuid not null references geography.nodes (id),         -- delivery area
  pincode text check (pincode ~ '^[1-9][0-9]{5}$'),
  address text not null check (length(address) between 5 and 500),
  contact_name text not null check (length(contact_name) between 1 and 120),
  contact_phone text not null check (contact_phone ~ '^\+[1-9][0-9]{7,14}$'),
  payment_method text not null check (payment_method in ('online', 'cod')),
  total_gross_paise bigint not null check (total_gross_paise >= 0),
  total_net_paise bigint not null check (total_net_paise >= 0),
  status text not null default 'awaiting_payment' check (status in ('awaiting_payment', 'paid', 'placed', 'expired', 'failed', 'cancelled', 'needs_refund')),
  idempotency_key text not null check (length(idempotency_key) between 8 and 80),
  expires_at timestamptz,                                        -- unpaid checkouts expire and release stock
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index checkouts_idempotency on orders.checkouts (person_id, idempotency_key);
create index checkouts_waiting on orders.checkouts (expires_at) where status = 'awaiting_payment';

-- ── orders: one per seller in a checkout ─────────────────────────────────────────────────────────────────────────
create table orders.orders (
  id uuid primary key,
  number text not null unique,                                   -- OD-100001
  checkout_id uuid not null references orders.checkouts (id),
  person_id uuid not null references identity.persons (id),
  organisation_id uuid references accounts.organisations (id),
  seller_id uuid references partners.partners (id),              -- null: GETITALL sells
  node_id uuid not null references geography.nodes (id),
  payment_method text not null check (payment_method in ('online', 'cod')),
  status text not null check (status in ('awaiting_payment', 'placed', 'accepted', 'rejected', 'packed', 'dispatched', 'delivered', 'cancelled', 'returned')),
  status_reason text,
  total_gross_paise bigint not null check (total_gross_paise >= 0),
  total_net_paise bigint not null check (total_net_paise >= 0),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index orders_checkout on orders.orders (checkout_id);
create index orders_person on orders.orders (person_id, created_at desc);
create index orders_seller on orders.orders (seller_id, status);
create index orders_node on orders.orders (node_id, status);

create table orders.lines (
  id uuid primary key,
  order_id uuid not null references orders.orders (id),
  variant_id uuid not null references catalogue.variants (id),
  pack_id uuid references catalogue.packs (id),
  quantity integer not null check (quantity > 0),
  units integer not null check (units > 0),                      -- quantity × pack units: what stock moves
  item_name text not null,
  variant_name text not null,
  pack_name text,
  hsn_sac text,
  gst_rate_bp integer not null check (gst_rate_bp between 0 and 2800),
  unit_gross_paise bigint not null check (unit_gross_paise >= 0),
  unit_net_paise bigint not null check (unit_net_paise >= 0),
  total_gross_paise bigint not null check (total_gross_paise >= 0),
  total_net_paise bigint not null check (total_net_paise >= 0),
  price_list_id uuid references pricing.price_lists (id),
  offer_id uuid references partners.offers (id),
  return_days integer
);
create index lines_order on orders.lines (order_id);

-- ── the order history: every status change, never edited ──────────────────────────────────────────────────────────
create table orders.events (
  id uuid primary key,
  order_id uuid not null references orders.orders (id),
  status text not null,
  note text,
  actor_id uuid,
  actor_label text,
  at timestamptz not null default now()
);
create index events_order on orders.events (order_id, at);
create function orders.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'orders.events is append-only';
end $$;
create trigger events_append_only before update or delete on orders.events for each row execute function orders.refuse_change();

-- ── payments: one per checkout ───────────────────────────────────────────────────────────────────────────────────
create table payments.payments (
  id uuid primary key,
  checkout_id uuid not null unique references orders.checkouts (id),
  method text not null check (method in ('online', 'cod')),
  gateway text not null check (gateway in ('sandbox', 'razorpay', 'cashfree', 'cod')),
  gateway_order_id text,
  gateway_payment_id text,
  amount_paise bigint not null check (amount_paise >= 0),
  captured_paise bigint not null default 0 check (captured_paise >= 0),
  status text not null default 'created' check (status in ('created', 'captured', 'failed', 'expired', 'cod_pending', 'cod_collected', 'cancelled')),
  failure_reason text,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index payments_gateway_order on payments.payments (gateway, gateway_order_id) where gateway_order_id is not null;

-- Every webhook or status answer from a gateway, stored once per gateway event id.
create table payments.events (
  id uuid primary key,
  gateway text not null,
  event_id text not null,
  kind text not null,
  payment_id uuid references payments.payments (id),
  payload jsonb not null,
  outcome text,
  received_at timestamptz not null default now()
);
create unique index events_once on payments.events (gateway, event_id);

-- The money ledger: captures, COD collections, refunds. Never edited.
create table payments.entries (
  id uuid primary key,
  payment_id uuid not null references payments.payments (id),
  order_id uuid references orders.orders (id),
  kind text not null check (kind in ('captured', 'cod_collected', 'refunded')),
  amount_paise bigint not null,                                  -- money in is positive, refunds negative
  reference text,
  at timestamptz not null default now()
);
create index entries_payment on payments.entries (payment_id);
create function payments.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'payments.entries and payments.events are append-only';
end $$;
create trigger entries_append_only before update or delete on payments.entries for each row execute function payments.refuse_change();
create trigger events_append_only before delete on payments.events for each row execute function payments.refuse_change();

-- ── permissions and roles (changeable by admins afterwards) ─────────────────────────────────────────────────
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000201', '0190f000-0000-7000-8000-000000000202']::uuid[]) r,
  unnest(array['orders:read', 'orders:manage', 'payments:read']) p
on conflict do nothing;
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000203', '0190f000-0000-7000-8000-000000000204']::uuid[]) r,
  unnest(array['orders:read', 'orders:manage']) p
on conflict do nothing;
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000205']::uuid[]) r, unnest(array['orders:read', 'payments:read']) p
on conflict do nothing;
