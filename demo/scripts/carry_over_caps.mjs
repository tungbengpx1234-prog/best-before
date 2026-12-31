// Prepare SQL that copies preview search counts into a new caps database.
// This script does not connect to Cloudflare and does not change the preview.
// Usage: node scripts/carry_over_caps.mjs snapshot.json > carry.sql
import fs from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("Usage: node scripts/carry_over_caps.mjs snapshot.json");
  process.exit(1);
}
const snap = JSON.parse(fs.readFileSync(file, "utf8"));
const total = Number(snap.total_used);
const dayUsed = Number(snap.day_used);
const day = String(snap.day_utc || "");
if (!Number.isInteger(total) || total < 0 || !Number.isInteger(dayUsed) || dayUsed < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
  console.error("snapshot needs integer total_used, integer day_used, and day_utc YYYY-MM-DD");
  process.exit(1);
}
const started = String(snap.started_at || "carried").replaceAll("'", "");
process.stdout.write(`-- Carry preview search counts once. Re-running this file does not add the counts again.
CREATE TABLE IF NOT EXISTS cap_carry_over (
  id TEXT PRIMARY KEY,
  total_used INTEGER NOT NULL,
  day_utc TEXT NOT NULL,
  day_used INTEGER NOT NULL,
  applied_at TEXT NOT NULL
);
INSERT OR IGNORE INTO search_total (id, n, started_at)
SELECT 'pre_judging', ${total}, '${started}'
WHERE NOT EXISTS (SELECT 1 FROM cap_carry_over WHERE id = 'preview');
UPDATE search_total SET n = ${total}
WHERE id = 'pre_judging' AND NOT EXISTS (SELECT 1 FROM cap_carry_over WHERE id = 'preview');
INSERT INTO site_day (day, n)
SELECT '${day}', ${dayUsed}
WHERE NOT EXISTS (SELECT 1 FROM cap_carry_over WHERE id = 'preview')
ON CONFLICT(day) DO UPDATE SET n = ${dayUsed};
INSERT OR IGNORE INTO cap_carry_over (id, total_used, day_utc, day_used, applied_at)
VALUES ('preview', ${total}, '${day}', ${dayUsed}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
`);
