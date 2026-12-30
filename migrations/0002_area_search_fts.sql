CREATE TABLE IF NOT EXISTS area_catalog (
  pcode TEXT PRIMARY KEY,
  level TEXT NOT NULL,
  primary_label TEXT NOT NULL,
  secondary_label TEXT,
  tertiary_label TEXT,
  folded_primary TEXT NOT NULL,
  folded_place TEXT NOT NULL,
  utility_ids TEXT NOT NULL,
  rank_bonus REAL NOT NULL DEFAULT 0,
  seed_batch TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS area_catalog_seed_batch ON area_catalog (seed_batch);

CREATE VIRTUAL TABLE IF NOT EXISTS area_catalog_fts USING fts5(
  folded_primary,
  folded_place,
  content='area_catalog',
  content_rowid='rowid',
  tokenize='unicode61'
);

CREATE TRIGGER IF NOT EXISTS area_catalog_ai AFTER INSERT ON area_catalog BEGIN
  INSERT INTO area_catalog_fts(rowid, folded_primary, folded_place)
  VALUES (new.rowid, new.folded_primary, new.folded_place);
END;

CREATE TRIGGER IF NOT EXISTS area_catalog_ad AFTER DELETE ON area_catalog BEGIN
  INSERT INTO area_catalog_fts(area_catalog_fts, rowid, folded_primary, folded_place)
  VALUES ('delete', old.rowid, old.folded_primary, old.folded_place);
END;

CREATE TRIGGER IF NOT EXISTS area_catalog_au AFTER UPDATE ON area_catalog BEGIN
  INSERT INTO area_catalog_fts(area_catalog_fts, rowid, folded_primary, folded_place)
  VALUES ('delete', old.rowid, old.folded_primary, old.folded_place);
  INSERT INTO area_catalog_fts(rowid, folded_primary, folded_place)
  VALUES (new.rowid, new.folded_primary, new.folded_place);
END;
