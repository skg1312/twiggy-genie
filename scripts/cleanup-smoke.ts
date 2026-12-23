/**
 * Removes the leftover accounts that earlier smoke-test runs created, so the admin numbers show real people.
 * It matches ONLY the exact email patterns the smoke tests generate, and never an admin, a test-token account,
 * the demo accounts, or anyone who signed up by hand.
 *
 *   npm run db:cleanup-smoke            lists what it would delete
 *   npm run db:cleanup-smoke -- --yes   deletes them (their orders, carts and chats go with them)
 */
import { closePool, query } from "../src/lib/db";

const PATTERN = "^(chat|smoke|smoke\\.other|dash\\.smoke|admin\\.smoke|user\\.smoke|group\\.smoke)\\.[a-z0-9]+@example\\.com$";

async function main() {
  const yes = process.argv.includes("--yes");
  const rows = await query<{ id: string; email: string; created_at: string; orders: number }>(
    `SELECT u.id, u.email, u.created_at, (SELECT count(*) FROM orders o WHERE o.user_id = u.id)::int AS orders
       FROM users u WHERE u.is_admin = false AND u.is_eval = false AND u.email ~ $1 ORDER BY u.created_at`, [PATTERN]);
  if (rows.length === 0) { console.log("No leftover smoke-test accounts. Nothing to do."); return; }
  for (const r of rows) console.log(`  ${r.email}  (${r.orders} order${r.orders === 1 ? "" : "s"})`);
  if (!yes) { console.log(`\n${rows.length} account(s) match. Run again with --yes to delete them.`); return; }
  const gone = await query("DELETE FROM users WHERE id = ANY($1::uuid[]) RETURNING id", [rows.map((r) => r.id)]);
  console.log(`\nDeleted ${gone.length} account(s).`);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => closePool());
