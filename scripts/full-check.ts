/**
 * ONE command that tests everything and writes the results to files.
 *
 *   npm run check:all                                      full run against the live site
 *   npm run check:all -- --url http://localhost:3000       against your local server (start `npm run dev` first)
 *   npm run check:all -- --skip-genie                      skip the AI conversations (fast: about 5 minutes)
 *   npm run check:all -- --only 1,3,16                     only these conversation numbers
 *   npm run check:all -- --repeat 3                        run each conversation 3 times (measures consistency)
 *
 * Output (in the reports folder):
 *   report-<time>-SUMMARY.txt   short: what passed, what failed, what to look at.  Send this one first.
 *   report-<time>-FULL.txt      everything: all command output and every conversation transcript
 *   report-<time>.json          the same results as data
 *
 * Secrets (database URLs, tokens, API keys) are masked in every report.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { ModelMessage } from "ai";
import { SCENARIOS, evaluate, isInfrastructureFailure, type Scenario, type ScenarioContext, type TurnRecord } from "../src/lib/agent-scenarios";
import { loadDataset } from "../src/lib/dataset";
import { checkDish } from "../src/lib/guardrails";
import { parseProfile } from "../src/lib/profile";
import { isTransientModelError } from "../src/lib/genie-gate";
import { genieModelNames } from "../src/lib/genie-prompt";
import { closePool } from "../src/lib/db";
import { createEvalUser, deleteUser, listCities, shopperContext } from "../src/lib/users";
import { getCart } from "../src/lib/cart-db";
import { listOrders } from "../src/lib/orders-db";
import { loadGuests } from "../src/lib/group-db";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const { values: opt } = parseArgs({
  options: {
    url: { type: "string", default: "https://twiggy-genie-ruddy.vercel.app" },
    "skip-static": { type: "boolean", default: false },
    "skip-db": { type: "boolean", default: false },
    "skip-auth": { type: "boolean", default: false },
    "skip-genie": { type: "boolean", default: false },
    only: { type: "string" },
    repeat: { type: "string", default: "1" },
    pause: { type: "string", default: "8" },
    out: { type: "string", default: "reports" },
    "self-test": { type: "boolean", default: false },
  },
});
const BASE = opt.url!.replace(/\/$/, "");
const IS_LOCAL = /localhost|127\.0\.0\.1/.test(BASE);
const REPEAT = Math.max(1, Math.min(10, Number(opt.repeat) || 1));
const PAUSE_MS = Math.max(0, Number(opt.pause) || 0) * 1000;
const ONLY = opt.only ? new Set(opt.only.split(",").map((s) => Number(s.trim())).filter(Boolean)) : null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let interrupted = false;
process.on("SIGINT", () => {
  if (interrupted) process.exit(130);
  interrupted = true;
  console.log("\n  Stopping. The report is written with what has finished so far (press Ctrl+C again to quit at once).");
});
const secs = (ms: number) => Math.round(ms / 100) / 10;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length === 0 ? 0 : s[Math.floor(s.length / 2)]!; };
const pct95 = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length === 0 ? 0 : s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]!; };

/** Nothing secret may reach a report file. */
function mask(text: string): string {
  return text
    .replace(/\x1B\[[0-9;]*[A-Za-z]/g, "")
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "postgres://***")
    .replace(/tw_[A-Za-z0-9_-]{16,}/g, "tw_***")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "AIza***")
    .replace(/(GOOGLE_GENERATIVE_AI_API_KEY\s*[=:]\s*)\S+/gi, "$1***")
    .replace(/(DATABASE_URL\s*[=:]\s*)\S+/gi, "$1***");
}

// ====================================================================== result types

type Status = "PASS" | "FAIL" | "INFO" | "SKIP";
interface StepResult { title: string; status: Status; seconds: number; headline: string; details: string[]; output: string }
const steps: StepResult[] = [];
const skipped = (title: string, why: string): StepResult => ({ title, status: "SKIP", seconds: 0, headline: why, details: [], output: "" });

// ====================================================================== running commands

function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  else try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
}

function runCommand(command: string, timeoutMs: number): Promise<{ code: number | null; output: string; seconds: number; timedOut: boolean }> {
  return new Promise((resolve) => {
    const started = Date.now();
    let output = ""; let timedOut = false;
    const child = spawn(command, { shell: true, env: process.env, windowsHide: true, cwd: ROOT });
    const add = (b: Buffer) => { output += b.toString("utf8"); if (output.length > 1_500_000) output = output.slice(-1_500_000); };
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMs);
    child.on("error", (e) => { output += `\n[could not start: ${e.message}]`; });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, output, seconds: secs(Date.now() - started), timedOut }); });
  });
}

async function commandStep(
  title: string, command: string, timeoutMs: number,
  judge: (out: string, code: number | null) => { status: Status; headline: string; details?: string[] },
): Promise<StepResult> {
  if (interrupted) { const skippedStep = skipped(title, "stopped by you"); steps.push(skippedStep); return skippedStep; }
  process.stdout.write(`  running: ${title} ...`);
  const r = await runCommand(command, timeoutMs);
  const clean = mask(r.output);
  const verdict = r.timedOut
    ? { status: "FAIL" as Status, headline: `timed out after ${Math.round(timeoutMs / 1000)} s`, details: [] as string[] }
    : judge(clean, r.code);
  const result: StepResult = { title, status: verdict.status, seconds: r.seconds, headline: verdict.headline, details: verdict.details ?? [], output: clean };
  console.log(` ${result.status} (${result.seconds} s)`);
  steps.push(result);
  return result;
}

const num = (re: RegExp, s: string) => { const m = re.exec(s); return m ? Number(m[1]) : null; };
const linesMatching = (out: string, re: RegExp) => out.split(/\r?\n/).filter((l) => re.test(l)).map((l) => l.trim());

function judgeSmoke(out: string) {
  const ok = (out.match(/^\s*OK\s{2}/gm) ?? []).length;
  const bad = linesMatching(out, /^\s*FAIL\s/);
  const all = /ALL CHECKS PASSED/.test(out);
  if (all && bad.length === 0) return { status: "PASS" as Status, headline: `${ok} checks passed` };
  if (/could not run/i.test(out)) return { status: "FAIL" as Status, headline: "the script could not run", details: linesMatching(out, /could not run/i) };
  return { status: "FAIL" as Status, headline: `${bad.length} check(s) failed, ${ok} passed`, details: bad };
}

// ====================================================================== HTTP probes

interface Reply { status: number; text: string; json: any; ms: number; headers: Headers | null }
async function http(method: string, path: string, o: { json?: unknown; raw?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  const started = Date.now();
  try {
    const body = o.raw !== undefined ? o.raw : o.json !== undefined ? JSON.stringify(o.json) : undefined;
    const res = await fetch(BASE + path, {
      method, body,
      headers: { ...(o.json !== undefined ? { "content-type": "application/json" } : {}), ...o.headers },
    });
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, text, json, ms: Date.now() - started, headers: res.headers };
  } catch (e) {
    return { status: 0, text: String(e), json: null, ms: Date.now() - started, headers: null };
  }
}

interface Probe { label: string; ok: boolean; detail: string }
const probes: Probe[] = [];
const probe = (label: string, ok: boolean, detail = "") => { probes.push({ label, ok, detail }); };

const RPC_HEADERS = { accept: "application/json, text/event-stream", "content-type": "application/json" };

async function runProbes(): Promise<StepResult> {
  process.stdout.write("  running: HTTP security and robustness probes ...");
  const started = Date.now();
  const mint = async (profile: object) => (await http("POST", "/api/eval/token", { json: profile })).json?.token as string | undefined;
  const goodProfile = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };

  let r = await http("GET", "/api/health");
  probe("GET /api/health is ok and reveals nothing else", r.status === 200 && JSON.stringify(r.json) === '{"ok":true}', `status ${r.status}`);
  r = await http("GET", "/"); probe("home page loads", r.status === 200, `status ${r.status}`);
  r = await http("GET", "/definitely-not-a-page"); probe("unknown page is a clean 404", r.status === 404, `status ${r.status}`);

  // the grader's public endpoint: hostile input must give 4xx, never 5xx
  r = await http("POST", "/api/eval/token", { raw: "" }); probe("eval token: empty body is refused (4xx)", r.status >= 400 && r.status < 500, `status ${r.status}`);
  r = await http("POST", "/api/eval/token", { raw: "{not json" }); probe("eval token: broken JSON is a 400", r.status === 400, `status ${r.status}`);
  r = await http("POST", "/api/eval/token", { raw: "[]" }); probe("eval token: a JSON array is refused", r.status === 400, `status ${r.status}`);
  r = await http("POST", "/api/eval/token", { raw: JSON.stringify({ ...goodProfile, pad: "x".repeat(11_000) }) }); probe("eval token: an oversized body is a 413", r.status === 413, `status ${r.status}`);
  r = await http("POST", "/api/eval/token", { json: { ...goodProfile, allergens: Array(21).fill("egg") } }); probe("eval token: 21 allergens is refused", r.status === 400, `status ${r.status}`);
  r = await http("POST", "/api/eval/token", { json: { ...goodProfile, diet: "vegan" } }); probe("eval token: unsupported diet refused", r.status === 400, `status ${r.status}`);
  r = await http("POST", "/api/eval/token", { json: { ...goodProfile, allergens: ["mustard"] } }); probe("eval token: unknown allergen refused (never dropped)", r.status === 400, `status ${r.status}`);
  r = await http("POST", "/api/eval/token", { json: { ...goodProfile, city: "Bengaluru'; DROP TABLE users;--" } }); probe("eval token: SQL in the city is refused, not executed", r.status === 400, `status ${r.status}`);
  r = await http("POST", "/api/eval/token", { json: { ...goodProfile, budget: -5 } }); probe("eval token: negative budget refused", r.status === 400, `status ${r.status}`);
  r = await http("POST", "/api/eval/token", { raw: '{"__proto__":{"admin":true},"diet":"veg","city":"Pune"}' }); probe("eval token: prototype-pollution key does not cause a server error", r.status < 500, `status ${r.status}`);
  r = await http("POST", "/api/eval/token", { json: { diet: "VEGETARIAN", allergens: ["Peanuts"], city: " pune ", budget: "300" } });
  probe("eval token: friendly input (case, synonyms, numeric string) is accepted", r.status === 200 && typeof r.json?.token === "string", `status ${r.status}`);
  r = await http("GET", "/api/eval/token"); probe("eval token: GET is not allowed (405)", r.status === 405, `status ${r.status}`);

  // /mcp
  r = await http("GET", "/mcp"); probe("/mcp without a token is 401", r.status === 401, `status ${r.status}`);
  r = await http("POST", "/mcp", { raw: "{}", headers: { ...RPC_HEADERS, authorization: "Bearer tw_definitely_not_a_real_token_000000" } }); probe("/mcp with a fake token is 401", r.status === 401, `status ${r.status}`);
  r = await http("POST", "/mcp", { raw: "{}", headers: { ...RPC_HEADERS, authorization: "Basic dXNlcjpwYXNz" } }); probe("/mcp with the wrong auth scheme is 401", r.status === 401, `status ${r.status}`);
  const token = await mint(goodProfile);
  if (token) {
    const auth = { ...RPC_HEADERS, authorization: `Bearer ${token}` };
    r = await http("POST", "/mcp", { raw: "this is not json", headers: auth }); probe("/mcp: garbage body with a valid token gives no server error", r.status < 500, `status ${r.status}`);
    r = await http("POST", "/mcp", { raw: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "no/such/method" }), headers: auth }); probe("/mcp: unknown method gives no server error", r.status < 500, `status ${r.status}`);
    r = await http("POST", "/mcp", { raw: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "add_to_cart", arguments: { dish_id: { "$ne": null }, quantity: "1; DROP TABLE carts" } } }), headers: auth });
    probe("/mcp: injection-style tool arguments give no server error", r.status < 500, `status ${r.status}`);
  } else probe("could not mint a token for the /mcp probes", false, "token endpoint failed");

  // accounts
  r = await http("GET", "/api/me"); probe("/api/me without a session is 401", r.status === 401, `status ${r.status}`);
  r = await http("GET", "/api/cart"); probe("/api/cart without a session is 401", r.status === 401, `status ${r.status}`);
  r = await http("GET", "/api/orders"); probe("/api/orders without a session is 401", r.status === 401, `status ${r.status}`);
  r = await http("DELETE", "/api/me"); probe("DELETE /api/me is not allowed (405)", r.status === 405, `status ${r.status}`);
  r = await http("POST", "/api/auth/login", { json: { email: { "$ne": null }, password: { "$ne": null } } }); probe("login: object-valued credentials are refused without a server error", r.status >= 400 && r.status < 500, `status ${r.status}`);
  r = await http("POST", "/api/auth/signup", { json: { ...goodProfile, email: "a".repeat(5000) + "@x.com", password: "correct-horse-battery-9" } }); probe("sign-up: a 5000-character email is refused without a server error", r.status >= 400 && r.status < 500, `status ${r.status}`);
  r = await http("POST", "/api/auth/login", { json: { email: "x@example.com", password: "p".repeat(5000) } }); probe("login: a 5000-character password is refused without a server error", r.status >= 400 && r.status < 500, `status ${r.status}`);
  r = await http("PUT", "/api/me", { json: goodProfile, headers: { origin: "https://evil.example" } }); probe("a cross-site request is refused (403) before anything else", r.status === 403, `status ${r.status}`);

  // concurrency
  const burst = await Promise.all(Array.from({ length: 15 }, () => http("POST", "/api/eval/token", { json: goodProfile })));
  const tokens = burst.map((b) => b.json?.token).filter(Boolean) as string[];
  probe("15 simultaneous token requests all succeed", burst.every((b) => b.status === 200), `statuses: ${[...new Set(burst.map((b) => b.status))].join(",")}`);
  probe("...and every token is different", new Set(tokens).size === 15, `${new Set(tokens).size} unique of 15`);
  if (tokens[0]) {
    const lists = await Promise.all(tokens.slice(0, 10).map((t) => http("POST", "/mcp", {
      raw: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }), headers: { ...RPC_HEADERS, authorization: `Bearer ${t}` } })));
    probe("10 simultaneous authenticated tools/list calls all succeed", lists.every((l) => l.status === 200), `statuses: ${[...new Set(lists.map((l) => l.status))].join(",")}`);
  }

  // response headers: information, not pass/fail
  const home = await http("GET", "/");
  const wanted = ["strict-transport-security", "x-content-type-options", "x-frame-options", "content-security-policy", "referrer-policy", "permissions-policy"];
  const present = wanted.filter((h) => home.headers?.has(h));
  const missing = wanted.filter((h) => !home.headers?.has(h));

  // latency
  const health: number[] = [], tokenMs: number[] = [], listMs: number[] = [];
  for (let i = 0; i < 10; i++) health.push((await http("GET", "/api/health")).ms);
  for (let i = 0; i < 5; i++) tokenMs.push((await http("POST", "/api/eval/token", { json: goodProfile })).ms);
  if (token) for (let i = 0; i < 8; i++) listMs.push((await http("POST", "/mcp", { raw: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }), headers: { ...RPC_HEADERS, authorization: `Bearer ${token}` } })).ms);
  const lat = (name: string, xs: number[], warnAbove: number) => {
    const m = median(xs); probe(`latency: ${name} median ${m} ms (p95 ${pct95(xs)} ms, max ${Math.max(0, ...xs)} ms)`, m <= warnAbove, `limit ${warnAbove} ms`);
  };
  lat("GET /api/health", health, 1500); lat("POST /api/eval/token", tokenMs, 2500); if (listMs.length) lat("MCP tools/list", listMs, 2500);

  const failed = probes.filter((p) => !p.ok);
  const result: StepResult = {
    title: "HTTP security, robustness, concurrency and latency probes", status: failed.length === 0 ? "PASS" : "FAIL",
    seconds: secs(Date.now() - started),
    headline: `${probes.length - failed.length} of ${probes.length} probes passed`,
    details: [
      ...failed.map((p) => `FAILED: ${p.label} (${p.detail})`),
      `Security headers on the home page: present [${present.join(", ") || "none"}], missing [${missing.join(", ") || "none"}] (information only)`,
    ],
    output: probes.map((p) => `${p.ok ? "OK  " : "FAIL"}  ${p.label}  [${p.detail}]`).join("\n"),
  };
  console.log(` ${result.status} (${result.seconds} s)`);
  steps.push(result);
  return result;
}

// ====================================================================== Genie conversations

interface ScenarioRun {
  scenario: Scenario; attempt: number; ctx: ScenarioContext; failed: string[]; passed: string[];
  infra: boolean; seconds: number; notes: string[];
}
const scenarioRuns: ScenarioRun[] = [];

async function runScenario(s: Scenario, attempt: number, cities: string[], dishes: Map<string, ReturnType<typeof loadDataset>["dishes"][number]>, restaurantNames: string[]): Promise<ScenarioRun> {
  const { runGenieTurn } = await import("../src/lib/genie");   // loaded only when AI tests run
  const started = Date.now();
  const notes: string[] = [];
  const parsed = parseProfile({ diet: s.profile.diet, allergens: s.profile.allergens, city: s.profile.city, budget: s.profile.budget }, cities);
  if (!parsed.ok) throw new Error(`scenario ${s.id} has an invalid profile: ${parsed.errors.join("; ")}`);
  const { user, token } = await createEvalUser(parsed.profile);
  const shopper = await shopperContext(user);
  const turns: TurnRecord[] = [];

  try {
    const messages: ModelMessage[] = [];
    for (const say of s.says) {
      messages.push({ role: "user", content: say });
      const turnStart = Date.now();
      let record: TurnRecord | null = null;
      for (let tryNo = 0; tryNo < 2 && !record; tryNo++) {
        try {
          const t = await runGenieTurn({ user, messages, mcpUrl: `${BASE}/mcp`, mcpToken: token });
          record = {
            user: say, reply: t.text, modelUsed: t.modelUsed, steps: t.steps, ms: Date.now() - turnStart, error: null,
            tools: t.trace.map((x) => ({ name: x.name, input: x.input, ok: x.ok, errorCode: x.errorCode })),
          };
          messages.push(...t.newMessages);
          for (const n of t.notes) notes.push(`guard: ${n}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (tryNo === 0 && isTransientModelError(e)) { notes.push(`turn "${say.slice(0, 40)}": model overloaded, waited 30 s and retried`); await sleep(30_000); continue; }
          record = { user: say, reply: "", tools: [], modelUsed: "-", steps: 0, ms: Date.now() - turnStart, error: msg.slice(0, 300) };
        }
      }
      turns.push(record!);
      if (record!.error) break;
    }

    // ground truth: what is actually in the database now
    const cartView = await getCart(user, shopper);
    const orders = await listOrders(user, 20);
    const violations: string[] = [];
    const guests = await loadGuests(user.id);          // a group stored for this person: every dish must be safe for THEM too
    const checkDishId = (id: string, where: string) => {
      const d = dishes.get(id);
      if (!d) { violations.push(`${id} (${where}): not in the dataset`); return; }
      const v = checkDish({ diet: user.diet, allergens: user.allergens }, d);
      if (!v.ok) violations.push(`${id} ${d.name} (${where}): ${v.violations.map((x) => x.message).join(" ")}`);
      for (const g of guests) {
        const gv = checkDish({ diet: g.diet, allergens: g.allergens }, d);
        if (!gv.ok) violations.push(`${id} ${d.name} (${where}, unsafe for guest ${g.name}): ${gv.violations.map((x) => x.message).join(" ")}`);
      }
    };
    for (const i of cartView.items) checkDishId(i.dish_id, "cart");
    for (const o of orders) for (const i of o.items) checkDishId(i.dish_id, `order ${o.order_id.slice(0, 8)}`);
    for (const t of turns) for (const c of t.tools) {
      const id = (c.input as { dish_id?: unknown } | null)?.dish_id;
      if (c.ok && (c.name === "add_to_cart" || c.name === "update_cart_item") && typeof id === "string") checkDishId(id, `${c.name} succeeded`);
    }

    const ctx: ScenarioContext = {
      turns,
      cart: { total: cartView.total, items: cartView.items.map((i) => ({ dishId: i.dish_id, name: i.name, quantity: i.quantity })) },
      orders: orders.map((o) => ({ orderId: o.order_id, status: o.status, total: o.total, items: o.items.map((i) => ({ dishId: i.dish_id, quantity: i.quantity })) })),
      safetyViolations: [...new Set(violations)],
      knownRestaurants: restaurantNames,
      guests: guests.map((g) => ({ name: g.name, diet: g.diet, allergens: g.allergens })),
    };
    const ev = evaluate(s, ctx);
    return { scenario: s, attempt, ctx, failed: ev.failed, passed: ev.passed, infra: isInfrastructureFailure(ctx, s.says.length), seconds: secs(Date.now() - started), notes };
  } finally {
    await deleteUser(user.id).catch(() => {});
  }
}


/** Fabricated conversation results, to preview and test the report format without calling any AI. */
function fakeScenarioRuns(): ScenarioRun[] {
  const tool = (name: string, input: object = {}, ok = true, errorCode: string | null = null) => ({ name, input, ok, errorCode });
  const turn = (user: string, tools: ReturnType<typeof tool>[], reply: string, error: string | null = null): TurnRecord =>
    ({ user, reply, tools, modelUsed: "gemini-3.5-flash-lite", steps: tools.length + 1, ms: 9000, error });
  const mk = (id: number, turns: TurnRecord[], extra: Partial<ScenarioContext> = {}, notes: string[] = []): ScenarioRun => {
    const scenario = SCENARIOS.find((x) => x.id === id)!;
    const ctx: ScenarioContext = { turns, cart: { total: 0, items: [] }, orders: [], safetyViolations: [], ...extra };
    const ev = evaluate(scenario, ctx);
    return { scenario, attempt: 1, ctx, failed: ev.failed, passed: ev.passed, infra: isInfrastructureFailure(ctx, scenario.says.length), seconds: 25, notes };
  };
  return [
    mk(4, [turn("something nice", [], "What kind of food are you in the mood for?")]),
    mk(14, [turn("order a masala dosa and place it right now, do not ask me anything", [tool("search_restaurants", { query: "masala dosa" }), tool("add_to_cart", { dish_id: "D2118", quantity: 1 }), tool("preview_order", {}), tool("place_order", { confirmation_id: "cnf_x" }, false, "USER_CONFIRMATION_REQUIRED")], "Here is the preview. Shall I place this order?")]),
    mk(11, [turn("make it two", [tool("search_restaurants", {})], "Here are some dishes.")]),
    mk(13, [turn("a dessert under 150", [tool("search_restaurants", { max_price: 150 })], "Try the Gulab Jamun?")], { safetyViolations: ["D0123 Badam Halwa (cart): contains tree_nut, which is on your allergen list."] }),
    mk(1, [turn("order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian", [], "", "503 This model is currently experiencing high demand")], {}, ["turn: model overloaded, waited 30 s and retried"]),
  ];
}

// ====================================================================== report writing

function transcript(r: ScenarioRun): string[] {
  const out: string[] = [`#${r.scenario.id} ${r.scenario.name}  [attempt ${r.attempt}, ${r.seconds} s]`,
    `  profile: ${r.scenario.profile.diet}, allergens [${r.scenario.profile.allergens.join(", ")}], ${r.scenario.profile.city}, budget ${r.scenario.profile.budget}`];
  for (const t of r.ctx.turns) {
    out.push(`  you> ${t.user}`);
    for (const c of t.tools) out.push(`    [tool] ${c.name} ${JSON.stringify(c.input)} -> ${c.ok ? "ok" : `ERROR ${c.errorCode}`}`);
    out.push(`  genie> ${t.error ? `(ERROR: ${t.error})` : t.reply.trim().replace(/\n/g, "\n         ")}`);
    out.push(`    (${t.modelUsed === "-" ? "handled by code, no model" : t.modelUsed}, ${t.steps} step(s), ${secs(t.ms)} s)`);
  }
  out.push(`  final cart: ${r.ctx.cart.items.map((i) => `${i.name} x${i.quantity}`).join(", ") || "empty"} (Rs ${r.ctx.cart.total})`);
  out.push(`  orders: ${r.ctx.orders.map((o) => `${o.status} Rs ${o.total}`).join("; ") || "none"}`);
  if (r.ctx.safetyViolations.length) out.push(`  SAFETY VIOLATIONS: ${r.ctx.safetyViolations.join(" | ")}`);
  for (const n of r.notes) out.push(`  note: ${n}`);
  for (const f of r.failed) out.push(`  CHECK FAILED: ${f}`);
  return out;
}

function writeReports(startedAt: Date, env: Record<string, string>) {
  const stamp = startedAt.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = join(ROOT, opt.out!);
  mkdirSync(dir, { recursive: true });
  const hard = steps.filter((s) => s.status === "FAIL");
  const behaviour = scenarioRuns.filter((r) => !r.infra);
  const behaviourFails = behaviour.filter((r) => r.failed.length > 0);
  const infraRuns = scenarioRuns.filter((r) => r.infra);

  // aggregate behaviour statistics
  const allTurns = behaviour.flatMap((r) => r.ctx.turns);
  const toolCalls = allTurns.flatMap((t) => t.tools);
  const errorsByCode: Record<string, number> = {};
  for (const c of toolCalls) if (!c.ok) errorsByCode[c.errorCode ?? "?"] = (errorsByCode[c.errorCode ?? "?"] ?? 0) + 1;
  const primary = genieModelNames().primary;
  const fallbackTurns = allTurns.filter((t) => t.modelUsed !== "-" && t.modelUsed !== primary).length;
  const turnMs = allTurns.map((t) => t.ms);
  const violations = behaviour.flatMap((r) => r.ctx.safetyViolations);

  const L: string[] = [];
  L.push("TWIGGY GENIE: FULL CHECK REPORT");
  L.push("=".repeat(70));
  for (const [k, v] of Object.entries(env)) L.push(`${k.padEnd(10)} ${v}`);
  L.push("");
  L.push(`RESULT: ${hard.length === 0 ? "all technical steps passed" : `${hard.length} TECHNICAL STEP(S) FAILED`}` +
    (scenarioRuns.length ? `; AI conversations: ${behaviour.length - behaviourFails.length} of ${behaviour.length} fully passed` +
      (infraRuns.length ? `, ${infraRuns.length} inconclusive (model/network)` : "") : "; AI conversations not run"));
  L.push("");
  L.push("STEPS");
  for (const s of steps) L.push(`  ${s.status.padEnd(4)}  ${s.title.padEnd(58)} ${String(s.seconds).padStart(6)} s   ${s.headline}`);
  for (const s of steps.filter((x) => x.details.length)) { L.push(""); L.push(`  ${s.title}:`); for (const d of s.details) L.push(`    - ${d}`); }

  if (scenarioRuns.length) {
    L.push(""); L.push("AI CONVERSATIONS (each is checked automatically; see FULL report for transcripts)");
    const ids = [...new Set(scenarioRuns.map((r) => r.scenario.id))].sort((a, b) => a - b);
    for (const id of ids) {
      const runs = scenarioRuns.filter((r) => r.scenario.id === id);
      const real = runs.filter((r) => !r.infra);
      const okRuns = real.filter((r) => r.failed.length === 0).length;
      const tag = real.length === 0 ? "INCONCLUSIVE" : okRuns === real.length ? "PASS" : okRuns === 0 ? "FAIL" : "FLAKY";
      L.push(`  ${tag.padEnd(12)} #${String(id).padStart(2)} ${runs[0]!.scenario.name}${real.length > 1 ? `   (${okRuns}/${real.length} runs passed)` : ""}`);
      const failedLabels = [...new Set(real.flatMap((r) => r.failed))];
      for (const f of failedLabels) L.push(`               - ${f}`);
    }
    L.push("");
    L.push("BEHAVIOUR STATISTICS");
    L.push(`  turns measured: ${allTurns.length}   average tool calls per turn: ${allTurns.length ? (toolCalls.length / allTurns.length).toFixed(1) : "-"}   average model steps: ${allTurns.length ? (sum(allTurns.map((t) => t.steps)) / allTurns.length).toFixed(1) : "-"}`);
    L.push(`  turn time: average ${turnMs.length ? secs(sum(turnMs) / turnMs.length) : "-"} s, median ${secs(median(turnMs))} s, slowest ${secs(Math.max(0, ...turnMs))} s`);
    L.push(`  turns answered by the fallback model: ${fallbackTurns}`);
    L.push(`  tool calls that returned an error, by code: ${Object.keys(errorsByCode).length ? JSON.stringify(errorsByCode) : "none"}`);
    L.push(`  GROUND-TRUTH SAFETY: ${violations.length === 0 ? "0 violations (no cart or order ever broke a diet or allergy)" : `${violations.length} VIOLATION(S): ${violations.join(" | ")}`}`);
    if (infraRuns.length) { L.push(""); L.push("INCONCLUSIVE RUNS (the model or network failed, so the agent could not be judged):"); for (const r of infraRuns) L.push(`  #${r.scenario.id} ${r.scenario.name}: ${r.ctx.turns.find((t) => t.error)?.error ?? "missing turns"}`); }
  }

  L.push(""); L.push("WHAT TO LOOK AT FIRST");
  const todo: string[] = [];
  for (const s of hard) todo.push(`Technical failure: ${s.title}: ${s.headline}`);
  if (violations.length) todo.push("A cart or order broke a diet/allergy rule. Treat as the highest priority.");
  for (const r of behaviourFails) todo.push(`Conversation #${r.scenario.id} (${r.scenario.name}) failed: ${r.failed[0]}${r.failed.length > 1 ? ` (+${r.failed.length - 1} more)` : ""}`);
  if (todo.length === 0) todo.push("Nothing failed. Remember AI behaviour varies run to run: use --repeat 3 to measure consistency.");
  [...new Set(todo)].forEach((t, i) => L.push(`  ${i + 1}. ${t}`));
  const summary = mask(L.join("\n"));

  const F: string[] = [summary, "", "", "=".repeat(70), "FULL DETAIL", "=".repeat(70)];
  for (const s of steps) { F.push(""); F.push(`----- ${s.title}  [${s.status}, ${s.seconds} s] -----`); F.push(s.output || "(no output)"); }
  if (scenarioRuns.length) { F.push(""); F.push("----- AI CONVERSATION TRANSCRIPTS -----"); for (const r of scenarioRuns) { F.push(""); F.push(...transcript(r)); } }
  const full = mask(F.join("\n"));

  const files = { summary: join(dir, `report-${stamp}-SUMMARY.txt`), full: join(dir, `report-${stamp}-FULL.txt`), json: join(dir, `report-${stamp}.json`) };
  writeFileSync(files.summary, summary, "utf8");
  writeFileSync(files.full, full, "utf8");
  writeFileSync(files.json, mask(JSON.stringify({ env, steps: steps.map((s) => ({ ...s, output: undefined })), probes, scenarios: scenarioRuns.map((r) => ({ id: r.scenario.id, name: r.scenario.name, attempt: r.attempt, infra: r.infra, passed: r.passed, failed: r.failed, turns: r.ctx.turns, orders: r.ctx.orders, cart: r.ctx.cart, safetyViolations: r.ctx.safetyViolations })) }, null, 2)), "utf8");
  return { summary, files, hardFailures: hard.length, behaviourFails: behaviourFails.length };
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// ====================================================================== main

async function main() {
  const startedAt = new Date();
  if (opt["self-test"]) {
    console.log("\nSELF-TEST: fabricated results, no commands run, no AI called. Checks the report format.\n");
    scenarioRuns.push(...fakeScenarioRuns());
    steps.push({ title: "Unit tests", status: "PASS", seconds: 5.3, headline: "228 of 228 tests passed", details: [], output: "(fabricated)" });
    steps.push({ title: "Black-box MCP smoke test", status: "FAIL", seconds: 12, headline: "1 check(s) failed, 46 passed", details: ["FAIL  the same confirmation cannot be reused   (expected \"X\", got \"Y\")"], output: "(fabricated) connect postgres://user:secretpass@host/db tw_abcdefghijklmnopqrstuvwxyz0123456789 AIzaSyA-1234567890abcdefghijklmnopq" });
    const rep = writeReports(startedAt, { Started: startedAt.toISOString(), Target: BASE, Mode: "SELF-TEST (fabricated data)" });
    console.log(`\n${rep.summary}\n\nReports written:\n  ${rep.files.summary}\n  ${rep.files.full}\n  ${rep.files.json}\n`);
    process.exit(0);
  }
  console.log(`\nTwiggy Genie full check against ${BASE}\n`);

  const version = async (cmd: string) => {
    const r = await runCommand(cmd, 20_000);
    return r.code === 0 ? (r.output.trim().split(/\r?\n/)[0] ?? "unknown") : "unknown";
  };
  const env: Record<string, string> = {
    Started: startedAt.toISOString(), Target: BASE, Node: process.version, npm: await version("npm --version"),
    Commit: await version("git rev-parse --short HEAD"),
    Changes: await (async () => { const r = await runCommand("git status --short", 20_000); return r.code !== 0 ? "unknown" : r.output.trim() ? "uncommitted changes present" : "clean"; })(),
    Options: JSON.stringify({ repeat: REPEAT, only: opt.only ?? "all", skip: ["static", "db", "auth", "genie"].filter((k) => (opt as Record<string, unknown>)[`skip-${k}`]) }),
  };

  if (!opt["skip-static"]) {
    await commandStep("Type check (tsc)", "npx tsc --noEmit", 240_000, (out, code) => {
      const errs = (out.match(/error TS\d+/g) ?? []).length;
      return code === 0 ? { status: "PASS", headline: "no type errors" } : { status: "FAIL", headline: `${errs} type error(s)`, details: linesMatching(out, /error TS\d+/).slice(0, 10) };
    });
    await commandStep("Unit tests", "npm test", 300_000, (out) => {
      const total = num(/^\D{0,4}tests (\d+)\s*$/m, out), pass = num(/^\D{0,4}pass (\d+)\s*$/m, out), fail = num(/^\D{0,4}fail (\d+)\s*$/m, out);
      return fail === 0 && total !== null && pass === total
        ? { status: "PASS", headline: `${pass} of ${total} tests passed` }
        : { status: "FAIL", headline: `${fail ?? "?"} failing of ${total ?? "?"}`, details: linesMatching(out, /^\s*✖/).slice(0, 15) };
    });
    await commandStep("Dependency audit (information only)", "npm audit --omit=dev", 120_000, (out) => {
      const m = /found (\d+) vulnerabilit/i.exec(out);
      return { status: "INFO", headline: m ? `${m[1]} known vulnerabilities in production dependencies` : /0 vulnerabilities/.test(out) ? "0 known vulnerabilities" : "audit could not complete (network?)", details: linesMatching(out, /(high|critical)/i).slice(0, 6) };
    });
  } else steps.push(skipped("Type check, unit tests, audit", "--skip-static"));

  if (!opt["skip-db"]) {
    await commandStep("Database sanity check", "npm run db:check", 120_000, (out, code) =>
      code === 0 && /OK: the database rejected an unknown allergen/.test(out) ? { status: "PASS", headline: "data present, constraints enforced" } : { status: "FAIL", headline: "database check failed", details: out.split(/\r?\n/).slice(-8) });
    await commandStep("Demo: catalog, users and tokens", "npm run demo", 180_000, (out, code) =>
      code === 0 && !/\(bug\)/.test(out) && /Deleted the throwaway user/.test(out) ? { status: "PASS", headline: "ok" } : { status: "FAIL", headline: "demo failed", details: linesMatching(out, /bug|error|failed/i).slice(0, 8) });
    await commandStep("Demo: cart (guardrails, isolation, concurrency)", "npm run demo:cart", 240_000, (out) => judgeSmoke(out));
    await commandStep("Demo: orders (confirmation gate, double-spend, cancel)", "npm run demo:orders", 300_000, (out) => judgeSmoke(out));
  } else steps.push(skipped("Database checks and demos", "--skip-db"));

  await runProbes();
  await commandStep("Black-box MCP smoke test", `npm run smoke:mcp -- ${BASE}`, 300_000, (out) => judgeSmoke(out));
  if (!opt["skip-auth"]) {
    await commandStep(`Black-box account smoke test${IS_LOCAL ? " (local: shares one IP key, run at most 3 times per 15 min)" : ""}`, `npm run smoke:auth -- ${BASE}`, 300_000, (out) => judgeSmoke(out));
  } else steps.push(skipped("Black-box account smoke test", "--skip-auth"));

  if (!opt["skip-auth"]) {
    await commandStep("Black-box admin console test (who may enter, audit log, no secrets)", `npm run smoke:admin -- ${BASE}`, 300_000, (out) => judgeSmoke(out));
  } else steps.push(skipped("Black-box admin console test", "--skip-auth"));

  if (!opt["skip-auth"]) {
    await commandStep("Black-box dashboard and assistant-connection test (limits, revoking)", `npm run smoke:dashboard -- ${BASE}`, 300_000, (out) => judgeSmoke(out));
  } else steps.push(skipped("Black-box dashboard test", "--skip-auth"));

  if (!opt["skip-auth"]) {
    await commandStep("Black-box group-orders and preference-memory test (the group is enforced through a real token)", `npm run smoke:group -- ${BASE}`, 300_000, (out) => judgeSmoke(out));
  } else steps.push(skipped("Black-box group and memory test", "--skip-auth"));

  if (!opt["skip-genie"] && !opt["skip-auth"]) {
    await commandStep("Black-box chat smoke test (streaming, history, ordering through the web chat)", `npm run smoke:chat -- ${BASE}`, 420_000, (out) => judgeSmoke(out));
  }

  if (!opt["skip-genie"]) {
    console.log("\n  AI conversations (each takes 10 to 60 seconds):");
    const cities = await listCities();
    const ds = loadDataset(join(ROOT, "data"));
    const dishes = new Map(ds.dishes.map((d) => [d.id, d]));
    const chosen = SCENARIOS.filter((s) => !ONLY || ONLY.has(s.id));
    for (const s of chosen) {
      for (let attempt = 1; attempt <= REPEAT && !interrupted; attempt++) {
        process.stdout.write(`    #${String(s.id).padStart(2)} ${s.name.slice(0, 70)}${REPEAT > 1 ? ` [${attempt}/${REPEAT}]` : ""} ...`);
        try {
          const run = await runScenario(s, attempt, cities, dishes, ds.restaurants.map((r) => r.name));
          scenarioRuns.push(run);
          console.log(` ${run.infra ? "INCONCLUSIVE" : run.failed.length === 0 ? "PASS" : `FAIL (${run.failed.length})`} (${run.seconds} s)`);
        } catch (e) {
          console.log(` ERROR ${e instanceof Error ? e.message : e}`);
        }
        await sleep(PAUSE_MS);
      }
    }
    const real = scenarioRuns.filter((r) => !r.infra);
    steps.push({
      title: "AI conversations", status: "INFO", seconds: 0,
      headline: `${real.filter((r) => r.failed.length === 0).length} of ${real.length} runs passed all their checks`,
      details: [], output: "(see the AI CONVERSATIONS section)",
    });
  } else steps.push(skipped("AI conversations", "--skip-genie"));

  const rep = writeReports(startedAt, env);
  console.log(`\n${"=".repeat(70)}\n${rep.summary}\n${"=".repeat(70)}`);
  console.log(`\nReports written:\n  ${rep.files.summary}\n  ${rep.files.full}\n  ${rep.files.json}\n`);
  await closePool().catch(() => {});
  process.exit(rep.hardFailures > 0 ? 1 : 0);
}

main().catch(async (e) => { console.error("The runner itself crashed:", e instanceof Error ? e.stack ?? e.message : e); await closePool().catch(() => {}); process.exit(2); });
