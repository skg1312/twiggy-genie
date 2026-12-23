/** Applies db/schema.sql to the database in DATABASE_URL. Safe to re-run. */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const schemaPath = join(dirname(fileURLToPath(import.meta.url)), "..", "db", "schema.sql");

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. Copy .env.example to .env and fill it in.");
  const { Pool } = createRequire(import.meta.url)("pg") as typeof import("pg");
  const pool = new Pool({ connectionString: url });
  try {
    await pool.query(readFileSync(schemaPath, "utf8"));
    console.log("Schema applied.");
  } finally {
    await pool.end();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
