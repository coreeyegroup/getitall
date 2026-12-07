-- GETITALL platform · 003 · user ID and password login (0.21.0, DEC-32).
-- Why: the owner chose user ID + password as the main login; phone codes stay available behind a setting and email
--   login comes later. Additive only: a new table, so the previous release still runs on this schema.
-- Must never: store a password in clear (scrypt hashes only), or allow two people the same user ID (case-insensitive).

create table identity.password_credentials (
  person_id uuid primary key references identity.persons (id),
  login_id text not null check (login_id ~ '^[a-z][a-z0-9._-]{2,39}$'),   -- stored in lower case
  password_hash text not null,          -- scrypt$N$r$p$salt$hash (base64url)
  must_change boolean not null default false,   -- set when someone else chose the password
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  changed_at timestamptz not null default now(),
  changed_by uuid
);
create unique index password_credentials_login_id on identity.password_credentials (login_id);
