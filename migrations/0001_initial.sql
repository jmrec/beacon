CREATE TABLE IF NOT EXISTS advisories (
  kind TEXT NOT NULL,
  id INTEGER NOT NULL,
  state TEXT NOT NULL,
  starts_at INTEGER,
  ends_at INTEGER,
  data TEXT NOT NULL,
  utility_id TEXT NOT NULL DEFAULT 'beneco',
  PRIMARY KEY (utility_id, kind, id)
);
CREATE INDEX IF NOT EXISTS advisories_utility_starts_at ON advisories (utility_id, starts_at);
CREATE INDEX IF NOT EXISTS advisories_ends_at ON advisories (ends_at);
CREATE INDEX IF NOT EXISTS advisories_state ON advisories (state);
CREATE TABLE IF NOT EXISTS pairs (
  feeder TEXT NOT NULL,
  barangay_id INTEGER NOT NULL,
  barangay TEXT NOT NULL,
  municipality TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gaps (
  at INTEGER NOT NULL,
  source TEXT NOT NULL,
  reason TEXT NOT NULL,
  utility_id TEXT NOT NULL DEFAULT 'beneco'
);
CREATE INDEX IF NOT EXISTS gaps_utility_at ON gaps (utility_id, at);
CREATE TABLE IF NOT EXISTS area_resolutions (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cause_categories (
  key TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  model TEXT NOT NULL,
  classified_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS advisory_placements (
  utility_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  id INTEGER NOT NULL,
  area_key TEXT NOT NULL,
  gazetteer_version TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (utility_id, kind, id)
);
