/**
 * Deletes the throwaway accounts a smoke test made (it needs DATABASE_URL, like the other database scripts).
 * Best effort: a smoke test run from a machine without database access simply leaves its account behind, and
 * `npm run db:cleanup-smoke` removes those later.
 */
export async function deleteTestAccounts(emails: string[]): Promise<string> {
  if (!process.env.DATABASE_URL) return "(the test account was left in place: no database access here. Run `npm run db:cleanup-smoke` later to remove it)";
  const { closePool, query } = await import("../src/lib/db");
  try {
    // never an admin and never a test-token account: a smoke test's own sign-ups are ordinary ones
    const rows = await query("DELETE FROM users WHERE lower(email) = ANY($1::text[]) AND is_admin = false AND is_eval = false RETURNING id", [emails.map((e) => e.toLowerCase())]);
    return `(${rows.length} test account${rows.length === 1 ? "" : "s"} deleted)`;
  } catch (e) {
    return `(could not delete the test accounts: ${e instanceof Error ? e.message : e})`;
  } finally {
    await closePool().catch(() => {});
  }
}
