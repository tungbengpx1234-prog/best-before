-- Base tables required by 0002_total_cap_and_hashed_visitors.sql.
-- Matches the schema of the preview caps database. Apply 0001, then 0002.
CREATE TABLE IF NOT EXISTS site_day (
  day TEXT PRIMARY KEY,
  n INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ip_search (
  ip TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ip_search_ip_ts ON ip_search (ip, ts);
