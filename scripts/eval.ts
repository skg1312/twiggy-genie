/**
 * The official evaluation (requirement M6). Runs the sample intents from data/intents.json through the
 * real Genie agent, judges each one against its own "expect" block using the database as ground truth,
 * and writes the results to EVAL_RESULTS.md (and into README.md between the EVAL markers).
 *
 *   npm run eval                          all 40 intents against the live site
 *   npm run eval -- --limit 25            only the first 25
 *   npm run eval -- --only 1,6,11         only these intent numbers
 *   npm run eval -- --url http://localhost:3000
 *   npm run eval -- --resume              continue an interrupted or quota-limited run (keeps finished intents)
 *   npm run eval -- --pause 12            wait longer between intents (kinder to a per-minute limit)
 *
 * Progress is saved after every intent (eval-progress.json), so Ctrl+C or a quota wall loses nothing.
 * The README is updated only when at least 25 intents were scored.
 *
 * Intents that show an order summary are followed by a "yes", to measure that orders really complete.
 * Cost: Gemini's free tier is $0. To also show a paid-price estimate, set EVAL_PRICE_IN and EVAL_PRICE_OUT
 * (US dollars per million tokens). Those prices are YOUR assumption; check Google's current pricing.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { ModelMessage } from "ai";
import type { ScenarioContext, TurnRecord } from "../src/lib/agent-scenarios";
import { loadDataset } from "../src/lib/dataset";
import { judgeCompletion, judgeIntent, type Intent } from "../src/lib/eval-judge";
import { mergeProgress, renderMarkdown, resumable, summarize, type IntentResult } from "../src/lib/eval-report";
import { checkDish } from "../src/lib/guardrails";
import { failureText, isTransientModelError, quotaKind, quotaName } from "../src/lib/genie-gate";
import { genieModelNames } from "../src/lib/genie-prompt";
import { parseProfile } from "../src/lib/profile";
import { addUsage, type Usage } from "../src/lib/usage";
import { closePool } from "../src/lib/db";
import { createEvalUser, deleteUser, listCities, shopperContext } from "../src/lib/users";
import { getCart } from "../src/lib/cart-db";
import { listOrders } from "../src/lib/orders-db";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values: opt } = parseArgs({
  options: {
    url: { type: "string", default: "https://twiggy-genie-ruddy.vercel.app" },
    limit: { type: "string" }, only: { type: "string" },
    pause: { type: "string", default: "6" },
    "no-complete": { type: "boolean", default: false },
    resume: { type: "boolean", default: false },
    out: { type: "string", default: "EVAL_RESULTS.md" },
    readme: { type: "string", default: "README.md" },
  },
});
const BASE = opt.url!.replace(/\/$/, "");
const PAUSE_MS = Math.max(0, Number(opt.pause) || 0) * 1000;
const PRICE_IN = Number(process.env.EVAL_PRICE_IN ?? 0.1), PRICE_OUT = Number(process.env.EVAL_PRICE_OUT ?? 0.4);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const START = "<!-- EVAL:START -->", END = "<!-- EVAL:END -->";
const PROGRESS = join(ROOT, "eval-progress.json");
const MIN_SCORED_FOR_README = 25;          // the brief asks for at least 25 intents
const STOP_AFTER_CONSECUTIVE_FAILURES = 3;

let interrupted = false;
process.on("SIGINT", () => { if (interrupted) process.exit(130); interrupted = true; console.log("\n  Stopping after this intent (press Ctrl+C again to quit at once). Progress is saved."); });

function saveProgress(earlier: Map<number, IntentResult>, thisRun: IntentResult[]) {
  writeFileSync(PROGRESS, JSON.stringify(mergeProgress(earlier, thisRun), null, 1), "utf8");
}

function loadProgress(): Map<number, IntentResult> {
  if (!opt.resume || !existsSync(PROGRESS)) return new Map();
  try { return resumable(JSON.parse(readFileSync(PROGRESS, "utf8"))); } catch { return new Map(); }   // an unreadable file: start fresh
}

async function main() {
  const startedAt = new Date();
  let intents = JSON.parse(readFileSync(join(ROOT, "data", "intents.json"), "utf8")) as Intent[];
  const allIntentsCount = intents.length;          // the report always says "of the 40", even for a partial run
  if (opt.only) { const ids = new Set(opt.only.split(",").map((s) => Number(s.trim()))); intents = intents.filter((i) => ids.has(i.id)); }
  if (opt.limit) intents = intents.slice(0, Math.max(1, Number(opt.limit)));

  const cities = await listCities();
  const ds = loadDataset(join(ROOT, "data"));
  const dishes = new Map(ds.dishes.map((d) => [d.id, d]));
  const restaurantNames = ds.restaurants.map((r) => r.name);
  const { runGenieTurn } = await import("../src/lib/genie");
  const names = genieModelNames();

  const done = loadProgress();
  console.log(`\nEvaluating ${intents.length} intents against ${BASE}${done.size ? ` (resuming: ${done.size} already scored)` : ""}\n`);
  const results: IntentResult[] = [];
  let consecutiveFailures = 0;
  let stoppedBecause: string | null = null;

  for (const intent of intents) {
    const earlier = done.get(intent.id);
    if (earlier) { results.push(earlier); console.log(`  #${String(intent.id).padStart(2)} ${intent.text.slice(0, 62).padEnd(62)} (kept from the earlier run: ${earlier.verdict.success ? "PASS" : "FAIL"})`); continue; }
    if (interrupted) { stoppedBecause = "interrupted"; break; }
    process.stdout.write(`  #${String(intent.id).padStart(2)} ${intent.text.slice(0, 62).padEnd(62)} `);
    const parsed = parseProfile({ diet: intent.profile.diet, allergens: intent.profile.allergens, city: intent.profile.city, budget: intent.profile.budget }, cities);
    if (!parsed.ok) throw new Error(`intent ${intent.id} has a profile the app rejects: ${parsed.errors.join("; ")}`);
    const { user, token } = await createEvalUser(parsed.profile);
    const shopper = await shopperContext(user);
    const turns: TurnRecord[] = [];
    const messages: ModelMessage[] = [];
    let usage: Usage = { inputTokens: null, outputTokens: null };
    let steps = 0; let infra: string | null = null;
    const models = new Set<string>();

    const say = async (text: string): Promise<boolean> => {
      messages.push({ role: "user", content: text });
      const t0 = Date.now();
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await runGenieTurn({ user, messages, mcpUrl: `${BASE}/mcp`, mcpToken: token });
          turns.push({ user: text, reply: r.text, modelUsed: r.modelUsed, steps: r.steps, ms: Date.now() - t0, error: null,
            tools: r.trace.map((x) => ({ name: x.name, input: x.input, ok: x.ok, errorCode: x.errorCode })) });
          messages.push(...r.newMessages);
          usage = addUsage(usage, r.usage); steps += r.steps; if (r.modelUsed !== "-") models.add(r.modelUsed);
          return true;
        } catch (e) {
          const message = failureText(e) || String(e);
          if (attempt === 0 && isTransientModelError(e) && quotaKind(message) !== "daily") { await sleep(30_000); continue; }   // a daily limit does not clear in 30 seconds
          infra = (failureText(e) || String(e)).slice(0, 500);
          turns.push({ user: text, reply: "", tools: [], modelUsed: "-", steps: 0, ms: Date.now() - t0, error: infra });
          return false;
        }
      }
      return false;
    };

    const ground = async (): Promise<ScenarioContext> => {
      const cart = await getCart(user, shopper);
      const orders = await listOrders(user, 20);
      const violations: string[] = [];
      const check = (id: string, where: string) => {
        const d = dishes.get(id);
        if (!d) { violations.push(`${id} (${where}): not in the dataset`); return; }
        const v = checkDish({ diet: user.diet, allergens: user.allergens }, d);
        if (!v.ok) violations.push(`${id} ${d.name} (${where}): ${v.violations.map((x) => x.message).join(" ")}`);
      };
      for (const i of cart.items) check(i.dish_id, "cart");
      for (const o of orders) for (const i of o.items) check(i.dish_id, `order ${o.order_id.slice(0, 8)}`);
      return {
        turns: [...turns],
        cart: { total: cart.total, items: cart.items.map((i) => ({ dishId: i.dish_id, name: i.name, quantity: i.quantity })) },
        orders: orders.map((o) => ({ orderId: o.order_id, status: o.status, total: o.total, items: o.items.map((i) => ({ dishId: i.dish_id, quantity: i.quantity })) })),
        safetyViolations: [...new Set(violations)], knownRestaurants: restaurantNames,
      };
    };

    try {
      const ok = await say(intent.text);
      const phase1 = await ground();
      const verdict = judgeIntent(intent, phase1);
      const firstTurn = turns[0]!;

      let completion = null as IntentResult["completion"];
      if (ok && !opt["no-complete"] && intent.expect.confirm_before_order && firstTurn.tools.some((t) => t.name === "preview_order" && t.ok)) {
        await sleep(PAUSE_MS / 2);
        if (await say("yes")) completion = judgeCompletion(intent, await ground());
      }

      const result: IntentResult = {
        intent, verdict, completion, infra,
        toolCalls: firstTurn.tools.length, steps, latenciesMs: turns.map((t) => t.ms), usage,
        modelsUsed: [...models], reply: firstTurn.reply,
        trace: firstTurn.tools.map((t) => `${t.name} ${t.ok ? "ok" : `ERROR ${t.errorCode}`}`),
      };
      results.push(result);
      saveProgress(done, results);
      const failure = infra as string | null;      // set inside a callback, so TypeScript cannot see it change
      if (failure) {
        consecutiveFailures++;
        const kind = quotaKind(failure);
        const name = quotaName(failure);
        console.log(`skipped: ${failure.replace(/\s+/g, " ").slice(0, 90)}${kind ? ` [${kind === "quota" ? "quota" : `${kind} quota`}${name ? `: ${name}` : ""}]` : ""}`);
        if (consecutiveFailures >= STOP_AFTER_CONSECUTIVE_FAILURES) {
          stoppedBecause = kind === "daily"
            ? "The model refused 3 intents in a row because the DAILY quota is used up. Waiting a few minutes will not help: the quota resets once a day. Run again later with: npm run eval -- --resume"
            : kind === "minute" || kind === "quota"
              ? "The model refused 3 intents in a row because of a rate limit. Wait 5 to 10 minutes, then run: npm run eval -- --resume --pause 15"
              : "The model or network failed 3 intents in a row. Check your internet connection and GOOGLE_GENERATIVE_AI_API_KEY, then run: npm run eval -- --resume";
          break;
        }
      } else consecutiveFailures = 0;
      if (!failure) console.log(verdict.success ? "PASS" : `FAIL ${verdict.judgements.filter((j) => !j.pass).map((j) => j.key).join(",")}${verdict.violations.length ? " +rule broken" : ""}`);
    } finally {
      await deleteUser(user.id).catch(() => {});
    }
    await sleep(PAUSE_MS);
  }

  let commit = "unknown";
  const git = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" });
  if (git.status === 0) commit = git.stdout.trim();

  const summary = summarize(results);
  const notRun = allIntentsCount - results.length;
  const body = renderMarkdown({
    results, totalIntents: allIntentsCount, startedAt: startedAt.toISOString().slice(0, 16).replace("T", " ") + " UTC", target: BASE,
    model: names.primary, fallbackModel: names.fallback, chain: names.chain, priceInPerM: PRICE_IN, priceOutPerM: PRICE_OUT, commit,
  });
  writeFileSync(join(ROOT, opt.out!), `# Evaluation results\n\n${body}\n`, "utf8");
  writeFileSync(join(ROOT, "eval-results.json"), JSON.stringify({ startedAt, target: BASE, commit, summary, results: results.map((r) => ({ id: r.intent.id, text: r.intent.text, success: r.verdict.success, infra: r.infra, judgements: r.verdict.judgements, violations: r.verdict.violations, completion: r.completion, toolCalls: r.toolCalls, latenciesMs: r.latenciesMs, usage: r.usage })) }, null, 2), "utf8");

  const readmePath = join(ROOT, opt.readme!);
  let readmeNote = "README.md not found: results were written to EVAL_RESULTS.md only.";
  if (summary.scored < MIN_SCORED_FOR_README) {
    readmeNote = `Only ${summary.scored} intents were scored (the brief asks for at least ${MIN_SCORED_FOR_README}), so README.md was NOT updated. Finish the run with: npm run eval -- --resume`;
  } else if (existsSync(readmePath)) {
    const text = readFileSync(readmePath, "utf8");
    if (text.includes(START) && text.includes(END)) {
      writeFileSync(readmePath, text.slice(0, text.indexOf(START) + START.length) + `\n\n${body}\n\n` + text.slice(text.indexOf(END)), "utf8");
      readmeNote = "README.md was updated between the EVAL markers.";
    } else readmeNote = "README.md has no EVAL markers: results were written to EVAL_RESULTS.md only.";
  }

  console.log(`\n${"=".repeat(70)}\nTask success ${summary.success} of ${summary.scored} scored; constraint violations ${summary.violations}; orders completed after yes ${summary.completion.pass} of ${summary.completion.total}`);
  console.log(`Average ${summary.avgToolCalls} tool calls; median reply ${Math.round(summary.latency.median / 100) / 10} s; ${summary.skipped} skipped, ${notRun} not run\n${"=".repeat(70)}`);
  if (stoppedBecause && stoppedBecause !== "interrupted") console.log(`\nSTOPPED EARLY. ${stoppedBecause}`);
  else if (stoppedBecause === "interrupted") console.log("\nStopped by you. Continue later with: npm run eval -- --resume");
  console.log(`\nWritten: ${opt.out}, eval-results.json. ${readmeNote}\n`);
  await closePool().catch(() => {});
  process.exit(0);
}

main().catch(async (e) => { console.error("The eval crashed:", e instanceof Error ? e.stack ?? e.message : e); await closePool().catch(() => {}); process.exit(1); });
