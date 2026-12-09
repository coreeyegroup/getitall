-- 012 · Support channels managed in the console (0.30.0). An administrator adds, edits, switches on or off and deletes
-- the WhatsApp and Telegram connections on a console page instead of editing platform.env. Tokens and secrets are kept
-- encrypted (AES-256-GCM with GETITALL_SECRET_KEY) and shown only as their last four characters; platform.env stays an
-- optional fallback when no row exists here. One connection per messenger. Only the conversations module writes it.
-- Additive only.

create table conversations.channel_settings (
  channel text primary key check (channel in ('whatsapp', 'telegram')),
  enabled boolean not null default false,
  -- Not secret: WhatsApp phone number ID, business account ID, app ID, Graph version; Telegram bot username.
  settings jsonb not null default '{}',
  -- Encrypted JSON of the secrets (access token, app secret, verify token; bot token, webhook secret). Null: use platform.env.
  secrets text,
  -- Last four characters of each secret, for display only.
  secret_hints jsonb not null default '{}',
  webhook_url text,
  webhook_connected_at timestamptz,
  checked_at timestamptz,
  check_ok boolean,
  check_message text,
  updated_by uuid references identity.persons (id),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into identity.role_permissions (role_id, permission)
select r, 'support:channels:manage' from unnest(array['0190f000-0000-7000-8000-000000000201', '0190f000-0000-7000-8000-000000000202']::uuid[]) r
on conflict do nothing;

-- A sole administrator may decide their own request when nobody else holds the permissions to decide it (owner
-- feedback, 9 Dec 2026). Such decisions are marked and audited; the second-person rule applies again by itself as soon
-- as another eligible person exists (checked by the approvals service at decision time).
alter table approvals.requests add column decided_alone boolean not null default false;
alter table approvals.requests drop constraint requests_check;
alter table approvals.requests add constraint requests_checker_differs check (checker_id is null or checker_id <> maker_id or decided_alone);
