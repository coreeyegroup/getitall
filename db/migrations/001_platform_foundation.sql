-- 001 · Platform foundation (0.18.0, Build Phase 0).
-- Records which release ran against this database, in which environment and when, so an operator or auditor can
-- see the release history from the data itself. Business tables arrive with their modules from Phase 1.
-- Rules for every migration: additive only, the previous release must still run on the new schema, never edited
-- once on main (AGENTS.md).
create table platform_release_log (
  id bigint generated always as identity primary key,
  version text not null check (version ~ '^\d+\.\d+\.\d+$'),
  revision text not null,
  environment text not null,
  migrated_at timestamptz not null default now()
);
