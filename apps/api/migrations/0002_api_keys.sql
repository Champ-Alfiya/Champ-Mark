-- API keys for programs and connectors (scripts, the MCP connector, other apps).
-- The secret is shown once at creation; only its SHA-256 hash is stored. Keys can be revoked.
CREATE TABLE api_keys (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,                 -- what it's for, e.g. "Claude connector - Deep"
  prefix        TEXT NOT NULL UNIQUE,          -- first 8 chars after "hub_", used to find the key fast
  hash          TEXT NOT NULL,                 -- sha-256 of the full key, hex
  scopes        TEXT NOT NULL DEFAULT 'read',  -- 'read' or 'read write'
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  last_used_at  TEXT,
  revoked_at    TEXT
);
