import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");

export function makeSQLiteD1({ migrate = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE site_day (day TEXT PRIMARY KEY, n INTEGER NOT NULL);
    CREATE TABLE ip_search (ip TEXT NOT NULL, ts INTEGER NOT NULL);
    CREATE INDEX ip_search_ip_ts ON ip_search (ip, ts);
  `);
  if (migrate) sqlite.exec(fs.readFileSync(path.join(root, "migrations/0002_total_cap_and_hashed_visitors.sql"), "utf8"));
  return {
    sqlite,
    // Compatibility accessors for the existing cap regression test.
    site: {
      get(day) { return sqlite.prepare("SELECT n FROM site_day WHERE day = ?").get(day)?.n; },
    },
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              const result = sqlite.prepare(sql).run(...args);
              return { meta: { changes: Number(result.changes) } };
            },
            async first() {
              return sqlite.prepare(sql).get(...args) ?? null;
            },
          };
        },
      };
    },
  };
}
