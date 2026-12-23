/**
 * The ONLY way to make someone an admin: a command run on your computer, with database access.
 * No web page, no API and no setting can do this.
 *
 *   npm run admin:grant -- you@example.com     make this account an admin (it must already exist: sign up first)
 *   npm run admin:revoke -- you@example.com    take it away again
 *   npm run admin:list                         who is an admin now
 */
import { closePool, query } from "../src/lib/db";

const [command, emailArg] = process.argv.slice(2);

async function main() {
  if (command === "list") {
    const rows = await query<{ email: string; created_at: string }>("SELECT email, created_at FROM users WHERE is_admin = true ORDER BY created_at");
    console.log(rows.length ? rows.map((r) => `  ${r.email}`).join("\n") : "  nobody is an admin yet");
    return;
  }
  if ((command !== "grant" && command !== "revoke") || !emailArg) {
    console.log("Usage: npm run admin:grant -- you@example.com   |   npm run admin:revoke -- you@example.com   |   npm run admin:list");
    process.exitCode = 1;
    return;
  }
  const email = emailArg.trim().toLowerCase();
  // real accounts only: a test account made by the public token endpoint can never be an admin
  const rows = await query<{ email: string }>(
    "UPDATE users SET is_admin = $2 WHERE lower(email) = $1 AND is_eval = false RETURNING email", [email, command === "grant"]);
  if (rows.length === 0) {
    console.log(`No account found for ${email}. Sign up on the website first, then run this again.`);
    process.exitCode = 1;
    return;
  }
  console.log(command === "grant" ? `${email} is now an admin. They can open /admin.` : `${email} is no longer an admin.`);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => closePool());
