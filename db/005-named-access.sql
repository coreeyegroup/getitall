CREATE TABLE identity_mode (
  id INTEGER PRIMARY KEY CHECK (id=1),
  mode TEXT NOT NULL CHECK (mode IN ('demo','account'))
) STRICT;
INSERT INTO identity_mode VALUES (1,'demo');

CREATE TABLE named_account (
  actor_id TEXT PRIMARY KEY REFERENCES actor(id),
  login TEXT NOT NULL UNIQUE,
  salt TEXT NOT NULL,
  verifier TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts>=0),
  locked_until INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE named_session (
  digest TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES named_account(actor_id),
  channel TEXT NOT NULL CHECK (channel IN ('web','mobile')),
  csrf TEXT NOT NULL,
  expires INTEGER NOT NULL
) STRICT;
CREATE INDEX named_session_actor ON named_session(actor_id);
CREATE INDEX named_session_expiry ON named_session(expires);

CREATE TABLE identity_event (
  id INTEGER PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES actor(id),
  login TEXT NOT NULL,
  event TEXT NOT NULL,
  recorded INTEGER NOT NULL
) STRICT;

-- Keep shared-code credentials disabled if an older release reopens this database.
CREATE TRIGGER named_access_guard_legacy_session
BEFORE INSERT ON session
WHEN (SELECT mode FROM identity_mode WHERE id=1)='account'
BEGIN
  SELECT RAISE(ABORT,'Shared sandbox sessions are disabled in named-account mode');
END;
