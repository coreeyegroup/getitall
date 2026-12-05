CREATE TABLE named_access_binding (
  actor_id TEXT PRIMARY KEY REFERENCES named_account(actor_id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE
) STRICT;
