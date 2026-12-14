-- AI Model Hub: initial schema (Cloudflare D1 / SQLite)
-- Engine-owned data (views, tasks, runs) is replaced by the engine on publish.
-- People-owned data (notes, queue, labels, actions, data team) is written only through the API.

-- Materialized views computed by the engine (overview, market, vision, ...). One row per view.
CREATE TABLE views (
  name        TEXT PRIMARY KEY,
  json        TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Test cases, per suite.
CREATE TABLE tasks (
  suite  TEXT NOT NULL,
  id     TEXT NOT NULL,
  title  TEXT NOT NULL,
  grp    TEXT NOT NULL DEFAULT '',
  tier   TEXT NOT NULL DEFAULT '',
  body   TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (suite, id)
);

-- Every model answer we have: one row per (suite, task, model, run). The latest attempt wins.
CREATE TABLE runs (
  suite     TEXT NOT NULL,
  task      TEXT NOT NULL,
  model     TEXT NOT NULL,
  run       INTEGER NOT NULL DEFAULT 1,
  status    TEXT NOT NULL,
  answered  TEXT,
  provider  TEXT,
  cost      REAL,
  secs      REAL,
  score     REAL,
  at        TEXT,
  payload   TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (suite, task, model, run)
);
CREATE INDEX runs_by_task ON runs (suite, task);
CREATE INDEX runs_by_model ON runs (model);

-- Team notes about models.
CREATE TABLE notes (
  id      TEXT PRIMARY KEY,
  at      TEXT NOT NULL,
  by      TEXT NOT NULL,
  model   TEXT NOT NULL,
  lane    TEXT NOT NULL,
  text    TEXT NOT NULL,
  rating  INTEGER
);
CREATE INDEX notes_by_model ON notes (model);

-- Benchmark requests (models or new kinds of job) and their state.
CREATE TABLE queue (
  id       TEXT PRIMARY KEY,
  at       TEXT NOT NULL,
  kind     TEXT NOT NULL,
  model    TEXT NOT NULL,
  by       TEXT NOT NULL DEFAULT '',
  why      TEXT NOT NULL DEFAULT '',
  status   TEXT NOT NULL DEFAULT 'waiting',
  result   TEXT
);

-- Switch / watch decisions from the market board (append-only; latest per model wins).
CREATE TABLE market_actions (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  at      TEXT NOT NULL,
  model   TEXT NOT NULL,
  action  TEXT NOT NULL,
  "to"    TEXT,
  by      TEXT NOT NULL DEFAULT '',
  why     TEXT NOT NULL DEFAULT ''
);

-- What the data team uses (single row, versioned by the log below).
CREATE TABLE data_team (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  json    TEXT NOT NULL,
  at      TEXT NOT NULL,
  by      TEXT NOT NULL DEFAULT ''
);

-- Human labels on Help-me-choose answers (ground truth for Jev routing).
CREATE TABLE labels (
  id   TEXT PRIMARY KEY,
  job  TEXT,
  by   TEXT NOT NULL DEFAULT '',
  at   TEXT NOT NULL
);

-- Work for the engine: benchmark runs, stops, refreshes. The engine claims and completes them.
CREATE TABLE jobs (
  id          TEXT PRIMARY KEY,
  at          TEXT NOT NULL,
  kind        TEXT NOT NULL,
  model       TEXT,
  by          TEXT NOT NULL DEFAULT '',
  budget      REAL,
  status      TEXT NOT NULL DEFAULT 'queued',   -- queued | claimed | done | failed
  claimed_at  TEXT,
  done_at     TEXT,
  result      TEXT
);
CREATE INDEX jobs_open ON jobs (status, at);

-- Audit trail for every write (who, what, when).
CREATE TABLE audit (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT NOT NULL,
  actor  TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}'
);
