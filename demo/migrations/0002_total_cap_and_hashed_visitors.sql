-- Best Before preview caps. Additive migration; existing daily counts are preserved.
CREATE TABLE IF NOT EXISTS search_total (
  id TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  started_at TEXT NOT NULL
);
INSERT OR IGNORE INTO search_total (id, n, started_at)
VALUES ('pre_judging', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TRIGGER IF NOT EXISTS ip_search_require_hash
BEFORE INSERT ON ip_search
WHEN length(NEW.ip) != 67 OR substr(NEW.ip, 1, 3) != 'h1_'
BEGIN
  SELECT RAISE(ABORT, 'visitor_hash_required');
END;

CREATE TRIGGER IF NOT EXISTS ip_search_reserve
BEFORE INSERT ON ip_search
BEGIN
  SELECT RAISE(ABORT, 'site_total_cap')
  WHERE NEW.ts < 1800207000000
    AND (SELECT n FROM search_total WHERE id = 'pre_judging') >= 100;
  SELECT RAISE(ABORT, 'cap_store_unavailable')
  WHERE (SELECT n FROM search_total WHERE id = 'pre_judging') IS NULL;
  SELECT RAISE(ABORT, 'site_daily_cap')
  WHERE COALESCE((SELECT n FROM site_day WHERE day = strftime('%Y-%m-%d', NEW.ts / 1000, 'unixepoch')), 0) >= 40;
  SELECT RAISE(ABORT, 'ip_hourly_cap')
  WHERE (SELECT COUNT(*) FROM ip_search WHERE ip = NEW.ip AND ts > NEW.ts - 3600000) >= 15;
END;

CREATE TRIGGER IF NOT EXISTS ip_search_count
AFTER INSERT ON ip_search
BEGIN
  INSERT OR IGNORE INTO site_day (day, n)
  VALUES (strftime('%Y-%m-%d', NEW.ts / 1000, 'unixepoch'), 0);
  UPDATE site_day SET n = n + 1
  WHERE day = strftime('%Y-%m-%d', NEW.ts / 1000, 'unixepoch');
  UPDATE search_total SET n = n + 1
  WHERE id = 'pre_judging' AND NEW.ts < 1800207000000;
END;
