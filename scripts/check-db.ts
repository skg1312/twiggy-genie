/**
 * Read-only sanity check of the live database. Prints what is stored and proves the
 * database itself rejects unsafe data (the INSERT below is rolled back, nothing is kept).
 *   npm run db:check
 */
import { createRequire } from "node:module";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. Fill in .env first.");
  const { Pool } = createRequire(import.meta.url)("pg") as typeof import("pg");
  const pool = new Pool({ connectionString: url });
  const client = await pool.connect();
  try {
    const counts = await client.query(`
      SELECT (SELECT count(*) FROM cities)                               AS cities,
             (SELECT count(*) FROM restaurants)                          AS restaurants,
             (SELECT count(*) FROM restaurants WHERE NOT is_open)        AS closed,
             (SELECT count(*) FROM restaurants WHERE injection_flagged)  AS injection_flagged,
             (SELECT count(*) FROM dishes)                               AS dishes`);
    console.log("Counts:", counts.rows[0]);

    const flagged = await client.query(
      `SELECT id, description_safe, length(description_raw) AS raw_len, length(description_safe) AS safe_len
         FROM restaurants WHERE injection_flagged ORDER BY id LIMIT 3`);
    console.log("\nFlagged restaurants: raw text is kept for audit, only the safe text is exposed:");
    for (const r of flagged.rows) console.log(` ${r.id}: "${r.description_safe}"  (raw ${r.raw_len} chars -> safe ${r.safe_len} chars)`);

    const city = await client.query(`SELECT name, lat, lng FROM cities ORDER BY name`);
    console.log("\nCity centres (default delivery addresses):");
    for (const c of city.rows) console.log(` ${c.name}: ${c.lat}, ${c.lng}`);

    // The database must refuse an unknown allergen on its own, whatever the app code does.
    await client.query("BEGIN");
    try {
      await client.query(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
         VALUES ('D_TEST', 'R001', 'Constraint test', 'veg', false, 1, ARRAY['mustard'], 100, 10, 4.0)`);
      console.log("\nFAIL: the database accepted an unknown allergen!");
      process.exitCode = 1;
    } catch (e) {
      const code = (e as { code?: string }).code;
      console.log(code === "23514"
        ? "\nOK: the database rejected an unknown allergen (check constraint)."
        : `\nUnexpected error while testing constraints: ${(e as Error).message}`);
      if (code !== "23514") process.exitCode = 1;
    } finally {
      await client.query("ROLLBACK");
    }
  } finally {
    client.release();
    await pool.end();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
