-- 011 · Customer support on WhatsApp and Telegram (0.29.0). Messages from each messenger arrive through a signed webhook,
-- are stored once per provider event, and are handled by a durable job queue: keyword commands, guided flows for orders,
-- returns and refunds, an optional AI agent, and handoff to people in the console inbox. A chat identity is linked to a
-- customer only by a matching verified phone number (masked order facts) or by a one-time link code made while logged in
-- (full order facts). Consent is an append-only record per contact and purpose. Only the conversations module writes
-- `conversations`; `jobs` is the shared queue any module may add to. Additive only.

create schema conversations;
create schema jobs;

-- ── jobs: a durable queue in PostgreSQL (no Redis); claimed with FOR UPDATE SKIP LOCKED, retried with backoff ──────
create table jobs.queue (
  id uuid primary key,
  kind text not null check (kind ~ '^[a-z][a-z0-9_.]{2,60}$'),
  payload jsonb not null default '{}',
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  max_attempts integer not null default 8 check (max_attempts between 1 and 50),
  run_after timestamptz not null default now(),
  locked_until timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index queue_due on jobs.queue (run_after) where status in ('queued', 'running');
create index queue_failed on jobs.queue (updated_at desc) where status = 'failed';

create sequence conversations.conversation_numbers start 100001;

-- ── contacts: one per messenger identity (WhatsApp business-scoped user ID or phone; Telegram user ID) ────────────
create table conversations.contacts (
  id uuid primary key,
  channel text not null check (channel in ('whatsapp', 'telegram')),
  external_id text not null check (length(external_id) between 1 and 160),
  phone text check (phone ~ '^\+[1-9][0-9]{7,14}$'),            -- only as the messenger itself vouched for it
  display_name text check (length(display_name) <= 120),
  person_id uuid references identity.persons (id),
  trust text not null default 'unlinked' check (trust in ('unlinked', 'linked', 'verified')),
  linked_at timestamptz,
  verified_at timestamptz,
  link_failures integer not null default 0,                      -- wrong link codes in a row; 5 locks linking for an hour
  link_locked_until timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((trust = 'unlinked') = (person_id is null))
);
create unique index contacts_identity on conversations.contacts (channel, external_id);
create index contacts_person on conversations.contacts (person_id) where person_id is not null;

-- ── consents: what a contact agreed to and withdrew, never edited ───────────────────────────────────────────────
create table conversations.consents (
  id uuid primary key,
  contact_id uuid not null references conversations.contacts (id),
  purpose text not null check (purpose in ('service', 'marketing')),
  granted boolean not null,
  source text not null check (source in ('first_message', 'keyword', 'console', 'link')),
  at timestamptz not null default now()
);
create index consents_contact on conversations.consents (contact_id, purpose, at desc);

-- ── inbound events: every webhook item, stored once per provider event id ─────────────────────────────────────────
create table conversations.inbound_events (
  id uuid primary key,
  channel text not null check (channel in ('whatsapp', 'telegram')),
  event_id text not null check (length(event_id) between 1 and 200),
  kind text not null check (kind in ('message', 'status', 'other')),
  payload jsonb not null,
  outcome text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);
create unique index inbound_events_once on conversations.inbound_events (channel, event_id);

-- ── conversations: one open conversation per contact at a time ───────────────────────────────────────────────────
create table conversations.conversations (
  id uuid primary key,
  number text not null unique,                                   -- CV-100001
  contact_id uuid not null references conversations.contacts (id),
  channel text not null check (channel in ('whatsapp', 'telegram')),
  person_id uuid references identity.persons (id),
  audience text not null default 'customer' check (audience in ('customer', 'partner')),
  queue text not null default 'bot' check (queue in ('bot', 'customer_experience', 'partner_support', 'grievance')),
  status text not null default 'bot' check (status in ('bot', 'waiting_agent', 'assigned', 'waiting_customer', 'resolved')),
  assignee_id uuid references identity.persons (id),
  node_id uuid references geography.nodes (id),                  -- the place of the customer's latest order, when known
  order_id uuid references orders.orders (id),
  failed_intents integer not null default 0,
  last_inbound_at timestamptz,
  window_expires_at timestamptz,                                 -- WhatsApp: free-form replies only before this
  handoff_at timestamptz,
  first_response_due_at timestamptz,
  first_response_at timestamptz,
  grievance_ack_due_at timestamptz,
  resolved_at timestamptz,
  resolved_by uuid,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index conversations_one_open on conversations.conversations (contact_id) where status <> 'resolved';
create index conversations_queue on conversations.conversations (queue, status, updated_at desc);
create index conversations_person on conversations.conversations (person_id, created_at desc) where person_id is not null;

-- ── messages: inbound, outbound and internal notes; bodies are cleared after the retention period ─────────────────
create table conversations.messages (
  id uuid primary key,
  conversation_id uuid not null references conversations.conversations (id),
  direction text not null check (direction in ('in', 'out', 'note')),
  author text not null check (author in ('customer', 'bot', 'agent', 'system')),
  author_id uuid,
  kind text not null check (kind in ('text', 'choice', 'contact', 'media', 'template', 'note')),
  body text check (length(body) <= 4096),
  redacted_at timestamptz,
  template text,
  provider_message_id text,
  status text not null check (status in ('received', 'sending', 'sent', 'delivered', 'read', 'failed')),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index messages_conversation on conversations.messages (conversation_id, created_at);
create index messages_provider on conversations.messages (provider_message_id) where provider_message_id is not null;
create index messages_retention on conversations.messages (created_at) where body is not null;

-- ── link codes: a logged-in customer proves that a chat is theirs ───────────────────────────────────────────────
create table conversations.link_codes (
  id uuid primary key,
  person_id uuid not null references identity.persons (id),
  code_hash text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by_contact uuid references conversations.contacts (id),
  created_at timestamptz not null default now()
);
create index link_codes_person on conversations.link_codes (person_id, created_at desc);
create index link_codes_open on conversations.link_codes (code_hash) where used_at is null;

create function conversations.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'conversations.consents is append-only';
end $$;
create trigger consents_never_change before update or delete on conversations.consents for each row execute function conversations.refuse_change();

-- ── roles and permissions (changeable by admins afterwards) ────────────────────────────────────────────────────────
insert into identity.roles (id, department_id, code, name, level) values
  ('0190f000-0000-7000-8000-000000000220', '0190f000-0000-7000-8000-000000000111', 'support_agent', 'Support agent', 'L1'),
  ('0190f000-0000-7000-8000-000000000221', '0190f000-0000-7000-8000-000000000111', 'support_lead', 'Support team lead', 'L2'),
  ('0190f000-0000-7000-8000-000000000222', '0190f000-0000-7000-8000-000000000111', 'grievance_officer', 'Grievance officer', 'L3')
on conflict do nothing;
insert into identity.role_permissions (role_id, permission)
select r, p from unnest(array['0190f000-0000-7000-8000-000000000201', '0190f000-0000-7000-8000-000000000202',
  '0190f000-0000-7000-8000-000000000221', '0190f000-0000-7000-8000-000000000222']::uuid[]) r,
  unnest(array['support:conversations:read', 'support:conversations:reply', 'support:conversations:manage']) p
union all
select '0190f000-0000-7000-8000-000000000220'::uuid, p from unnest(array['support:conversations:read', 'support:conversations:reply']) p
union all
select r, 'orders:read' from unnest(array['0190f000-0000-7000-8000-000000000220', '0190f000-0000-7000-8000-000000000221', '0190f000-0000-7000-8000-000000000222']::uuid[]) r
on conflict do nothing;
