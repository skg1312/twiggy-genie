/**
 * Black-box check of the ADMIN console on a running server. It signs up two throwaway accounts, makes one
 * an admin straight in the database (the only way there is), and tests the endpoints as an outsider, as an
 * ordinary user and as an admin. Both accounts and their audit rows are deleted at the end.
 *
 *   npm run smoke:admin                                -> http://localhost:3000
 *   npm run smoke:admin -- https://your-app.vercel.app
 *
 * Needs DATABASE_URL (the same database the server uses), like the other database scripts.
 */
import { closePool, query } from "../src/lib/db";

export {}; // makes this file a module, so its top-level names stay private

const BASE = (process.argv[2] ?? process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "  OK  " : " FAIL "} ${label}${ok ? "" : `   (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
}
const section = (t: string) => console.log(`\n${t}`);

async function call(method: string, path: string, cookie: string | null, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}

async function signUp(email: string): Promise<{ cookie: string; id: string }> {
  const res = await fetch(`${BASE}/api/auth/signup`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "veg", allergens: [], city: "Pune", email, password: "correct-horse-battery-9", name: "Admin Smoke" }) });
  const cookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("tw_session="))?.split(";")[0];
  const body = (await res.json()) as { user?: { id?: string } };
  if (!cookie || !body.user?.id) throw new Error(`sign-up failed (${res.status})`);
  return { cookie, id: body.user.id };
}

async function main() {
  console.log(`Testing the admin console on ${BASE}`);
  const stamp = Date.now().toString(36);
  const adminEmail = `admin.smoke.${stamp}@example.com`, userEmail = `user.smoke.${stamp}@example.com`;
  const admin = await signUp(adminEmail);
  const user = await signUp(userEmail);

  try {
    section("Nobody gets in without being an admin");
    for (const path of ["/api/admin/overview", "/api/admin/users", `/api/admin/user?id=${user.id}`, "/api/admin/orders"]) {
      expect(`${path}: signed out is refused (401)`, (await call("GET", path, null)).status, 401);
      expect(`${path}: an ordinary user is refused (403)`, (await call("GET", path, user.cookie)).status, 403);
      expect(`${path}: a signed-up account that is not an admin is refused (403)`, (await call("GET", path, admin.cookie)).status, 403);
    }
    expect("an ordinary user cannot run an action (403)", (await call("POST", "/api/admin/user", user.cookie, { id: admin.id, action: "clear_chat" })).status, 403);
    expect("the public account API does not say admin for an ordinary user", (await call("GET", "/api/me", user.cookie)).json?.is_admin, false);

    // the only way to become an admin
    await query("UPDATE users SET is_admin = true WHERE id = $1", [admin.id]);

    section("As an admin: reading");
    const ov = await call("GET", "/api/admin/overview", admin.cookie);
    expect("the overview works", [ov.status, typeof ov.json?.counts?.web_users, Array.isArray(ov.json?.audit)], [200, "number", true]);
    expect("the account API now says admin", (await call("GET", "/api/me", admin.cookie)).json?.is_admin, true);

    const list = await call("GET", `/api/admin/users?q=${encodeURIComponent(userEmail)}`, admin.cookie);
    expect("searching by email finds exactly that person", [list.status, list.json?.users?.length, list.json?.users?.[0]?.email], [200, 1, userEmail]);
    for (const nasty of ["%", "_", "\\", "'; DROP TABLE users;--", "a".repeat(500), "%00"]) {
      expect(`searching for ${JSON.stringify(nasty.slice(0, 12))} does not break anything`, (await call("GET", `/api/admin/users?q=${encodeURIComponent(nasty)}`, admin.cookie)).status, 200);
    }
    for (const page of ["0", "-5", "abc", "99999999"]) expect(`a strange page number (${page}) is handled`, (await call("GET", `/api/admin/users?page=${page}`, admin.cookie)).status, 200);

    const detail = await call("GET", `/api/admin/user?id=${user.id}`, admin.cookie);
    expect("one person's detail has profile, orders, cart and chat", [detail.status, detail.json?.user?.email, Array.isArray(detail.json?.orders), typeof detail.json?.cart, Array.isArray(detail.json?.chat?.uiTurns)], [200, userEmail, true, "object", true]);
    expect("NO password hash or token hash is ever returned", /password|hash|scrypt/i.test(detail.text + list.text + ov.text), false);
    expect("a malformed id is refused (400)", (await call("GET", "/api/admin/user?id=not-a-uuid", admin.cookie)).status, 400);
    expect("an injection-style id is refused (400)", (await call("GET", `/api/admin/user?id=${encodeURIComponent(`${user.id}' OR '1'='1`)}`, admin.cookie)).status, 400);
    expect("an unknown id is 404", (await call("GET", "/api/admin/user?id=00000000-0000-4000-8000-000000000000", admin.cookie)).status, 404);

    const orders = await call("GET", "/api/admin/orders?status=active", admin.cookie);
    expect("the orders list works", [orders.status, Array.isArray(orders.json?.items)], [200, true]);
    expect("an unknown filter does not break it", (await call("GET", "/api/admin/orders?status=zzz", admin.cookie)).status, 200);

    section("As an admin: actions");
    expect("a cross-site action is refused (403)", (await call("POST", "/api/admin/user", admin.cookie, { id: user.id, action: "clear_chat" }, { origin: "https://evil.example" })).status, 403);
    expect("an action that does not exist is refused (400)", (await call("POST", "/api/admin/user", admin.cookie, { id: user.id, action: "delete_user" })).status, 400);
    expect("there is no way to make someone an admin from the web (400)", (await call("POST", "/api/admin/user", admin.cookie, { id: user.id, action: "grant_admin" })).status, 400);
    expect("cancelling an order that does not exist is 404", (await call("POST", "/api/admin/orders", admin.cookie, { order_id: "00000000-0000-4000-8000-000000000000", action: "cancel" })).status, 404);
    expect("cancelling with a bad id is refused (400)", (await call("POST", "/api/admin/orders", admin.cookie, { order_id: "x", action: "cancel" })).status, 400);

    expect("the user is signed in before", (await call("GET", "/api/me", user.cookie)).status, 200);
    expect("'sign out everywhere' works", (await call("POST", "/api/admin/user", admin.cookie, { id: user.id, action: "sign_out_everywhere" })).json?.ok, true);
    expect("...and the user's session is now dead", (await call("GET", "/api/me", user.cookie)).status, 401);
    expect("'clear chat' works", (await call("POST", "/api/admin/user", admin.cookie, { id: user.id, action: "clear_chat" })).json?.ok, true);

    section("Everything is in the audit log");
    const after = await call("GET", "/api/admin/overview", admin.cookie);
    const audit: { action: string; admin_email: string | null }[] = after.json?.audit ?? [];
    for (const wanted of ["view_user", "sign_out_everywhere", "clear_chat"]) {
      expect(`the log has '${wanted}', by this admin`, audit.some((a) => a.action === wanted && a.admin_email === adminEmail), true);
    }
    // the log is shared: other admins' real actions are in it too, so judge the shape of every entry, not who made it
    expect("every entry names the admin who did it", audit.every((a) => typeof a.admin_email === "string" && a.admin_email.length > 0), true);

    section("Taking the role away");
    await query("UPDATE users SET is_admin = false WHERE id = $1", [admin.id]);
    expect("the very next request is refused (403): nothing is cached", (await call("GET", "/api/admin/overview", admin.cookie)).status, 403);
  } finally {
    await query("DELETE FROM admin_audit WHERE admin_email = $1", [adminEmail]).catch(() => {});
    await query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[admin.id, user.id]]).catch(() => {});
    await closePool();
  }

  console.log(failures === 0 ? "\nALL CHECKS PASSED (the two test accounts were deleted)" : `\n${failures} CHECK(S) FAILED (the two test accounts were deleted)`);
  if (failures > 0) process.exit(1);
}
main().catch(async (e) => { console.error("\nAdmin smoke test could not run:", e instanceof Error ? e.message : e); await closePool().catch(() => {}); process.exit(1); });
