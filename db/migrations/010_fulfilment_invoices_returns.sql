-- 010 · Fulfilment, GST invoices, returns, refunds and credit notes (0.28.0, Build Phase 3). A seller accepts, packs and
-- dispatches its order through a courier adapter; tracking is an append-only history; dispatch issues the GST invoice
-- (CGST and SGST inside a state, IGST across states) from a gap-free series per seller and financial year; a delivered
-- order may be returned within its return days; receiving a return restocks it, issues a credit note and refunds the
-- money (through the gateway, or by bank transfer for cash on delivery). Only the fulfilment module writes
-- `fulfilment`; only the invoicing module writes `invoicing`; only the payments module writes `payments`. Additive only.

create schema if not exists fulfilment;
create schema invoicing;

create sequence fulfilment.shipment_numbers start 100001;
create sequence fulfilment.return_numbers start 100001;
create sequence payments.refund_numbers start 100001;

-- ── shipments: one per dispatched order ─────────────────────────────────────────────────────────────────────────
create table fulfilment.shipments (
  id uuid primary key,
  number text not null unique,                                   -- SH-100001
  order_id uuid not null unique references orders.orders (id),
  courier text not null check (courier in ('manual', 'sandbox')),
  courier_name text not null check (length(courier_name) between 2 and 80),
  awb text not null check (length(awb) between 3 and 40),
  tracking_url text check (tracking_url ~ '^https://'),
  location_ids uuid[] not null default '{}',                     -- where the stock left from
  status text not null default 'booked' check (status in ('booked', 'in_transit', 'out_for_delivery', 'delivered', 'failed', 'returned_to_seller')),
  cod_amount_paise bigint not null default 0 check (cod_amount_paise >= 0),
  delivered_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now()
);
create unique index shipments_awb on fulfilment.shipments (courier, courier_name, awb);

create table fulfilment.tracking (
  id uuid primary key,
  shipment_id uuid not null references fulfilment.shipments (id),
  status text not null,
  note text,
  source text not null check (source in ('seller', 'staff', 'courier')),
  actor_id uuid,
  at timestamptz not null default now()
);
create index tracking_shipment on fulfilment.tracking (shipment_id, at);

-- ── returns: lines of a delivered order coming back ─────────────────────────────────────────────────────────────
create table fulfilment.returns (
  id uuid primary key,
  number text not null unique,                                   -- RT-100001
  order_id uuid not null references orders.orders (id),
  status text not null default 'requested' check (status in ('requested', 'approved', 'rejected', 'received', 'cancelled')),
  reason text not null check (length(reason) between 3 and 500),
  decision_note text,
  restocked boolean,
  total_gross_paise bigint not null check (total_gross_paise >= 0),
  total_net_paise bigint not null check (total_net_paise >= 0),
  requested_by uuid not null,
  decided_by uuid,
  received_by uuid,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index returns_order on fulfilment.returns (order_id);

create table fulfilment.return_lines (
  id uuid primary key,
  return_id uuid not null references fulfilment.returns (id),
  order_line_id uuid not null references orders.lines (id),
  quantity integer not null check (quantity > 0),
  units integer not null check (units > 0),
  total_gross_paise bigint not null check (total_gross_paise >= 0),
  total_net_paise bigint not null check (total_net_paise >= 0)
);
create index return_lines_return on fulfilment.return_lines (return_id);
create index return_lines_line on fulfilment.return_lines (order_line_id);

create function fulfilment.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'fulfilment.tracking and fulfilment.return_lines are append-only';
end $$;
create trigger tracking_append_only before update or delete on fulfilment.tracking for each row execute function fulfilment.refuse_change();
create trigger return_lines_append_only before update or delete on fulfilment.return_lines for each row execute function fulfilment.refuse_change();

-- ── invoices and credit notes: never edited, numbered without gaps per seller and financial year ───────────────────
create table invoicing.counters (
  series text not null,                                          -- GI/26 (GETITALL, FY 2026-27), P1001/26/C (credit notes)
  next_number integer not null default 1 check (next_number > 0),
  primary key (series)
);

create table invoicing.documents (
  id uuid primary key,
  kind text not null check (kind in ('invoice', 'credit_note')),
  number text not null unique check (length(number) <= 16 and number ~ '^[A-Z0-9/-]+$'), -- GST rule 46: at most 16 characters
  financial_year text not null check (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  order_id uuid not null references orders.orders (id),
  return_id uuid references fulfilment.returns (id),
  invoice_id uuid references invoicing.documents (id),           -- a credit note names its invoice
  seller_id uuid references partners.partners (id),              -- null: GETITALL
  seller_name text not null,
  seller_gstin text,
  seller_address text,
  seller_state_code text check (seller_state_code ~ '^[0-9]{2}$'),
  buyer_name text not null,
  buyer_gstin text,
  buyer_address text not null,
  place_of_supply text check (place_of_supply ~ '^[0-9]{2}$'),   -- GST state code of the delivery address
  supply text not null check (supply in ('intra_state', 'inter_state')),
  taxable_paise bigint not null check (taxable_paise >= 0),
  cgst_paise bigint not null check (cgst_paise >= 0),
  sgst_paise bigint not null check (sgst_paise >= 0),
  igst_paise bigint not null check (igst_paise >= 0),
  total_paise bigint not null check (total_paise >= 0),
  check (taxable_paise + cgst_paise + sgst_paise + igst_paise = total_paise),
  check (kind = 'invoice' or (invoice_id is not null and return_id is not null)),
  issued_at timestamptz not null default now()
);
create unique index documents_one_invoice on invoicing.documents (order_id) where kind = 'invoice';
create unique index documents_one_credit_note on invoicing.documents (return_id) where kind = 'credit_note';

create table invoicing.lines (
  id uuid primary key,
  document_id uuid not null references invoicing.documents (id),
  order_line_id uuid not null references orders.lines (id),
  description text not null,
  hsn_sac text,
  quantity integer not null check (quantity > 0),
  gst_rate_bp integer not null check (gst_rate_bp between 0 and 2800),
  taxable_paise bigint not null check (taxable_paise >= 0),
  cgst_paise bigint not null check (cgst_paise >= 0),
  sgst_paise bigint not null check (sgst_paise >= 0),
  igst_paise bigint not null check (igst_paise >= 0),
  total_paise bigint not null check (total_paise >= 0),
  check (taxable_paise + cgst_paise + sgst_paise + igst_paise = total_paise)
);
create index invoicing_lines_document on invoicing.lines (document_id);

create function invoicing.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'invoices and credit notes are never edited or deleted';
end $$;
create trigger documents_never_change before update or delete on invoicing.documents for each row execute function invoicing.refuse_change();
create trigger lines_never_change before update or delete on invoicing.lines for each row execute function invoicing.refuse_change();

-- ── refunds: money going back, through the gateway or by bank transfer ────────────────────────────────────────────
create table payments.refunds (
  id uuid primary key,
  number text not null unique check (length(number) <= 40),      -- RF-100001 (also the gateway's refund reference)
  payment_id uuid not null references payments.payments (id),
  order_id uuid references orders.orders (id),
  return_id uuid references fulfilment.returns (id),
  cause text not null check (cause in ('rejected', 'cancelled', 'returned', 'late_payment')),
  amount_paise bigint not null check (amount_paise > 0),
  route text not null check (route in ('gateway', 'bank_transfer')),
  -- pending_approval → queued → sending → processing → refunded | failed; bank transfers: awaiting_transfer → refunded
  status text not null check (status in ('pending_approval', 'queued', 'sending', 'processing', 'awaiting_transfer', 'refunded', 'failed', 'rejected')),
  gateway_refund_id text,
  reference text,                                                -- bank UTR for transfers
  failure_reason text,
  approval_id uuid,
  requested_by uuid,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index refunds_payment on payments.refunds (payment_id);
create index refunds_waiting on payments.refunds (status) where status in ('queued', 'processing', 'awaiting_transfer', 'sending');
create unique index refunds_one_per_return on payments.refunds (return_id) where return_id is not null;
create unique index refunds_one_per_order_cause on payments.refunds (order_id, cause) where order_id is not null and cause in ('rejected', 'cancelled');

-- ── permissions (changeable by admins afterwards) ────────────────────────────────────────────────────────────────
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000201', '0190f000-0000-7000-8000-000000000202']::uuid[]) r,
  unnest(array['payments:refund']) p
on conflict do nothing;
