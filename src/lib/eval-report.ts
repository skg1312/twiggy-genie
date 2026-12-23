/** Numbers and the Markdown report for the eval. Pure, so the arithmetic is tested. */
import type { Intent, IntentVerdict, Judgement } from "./eval-judge";
import type { Usage } from "./usage";

export interface IntentResult {
  intent: Intent;
  verdict: IntentVerdict;
  completion: Judgement | null;           // only for intents that previewed an order and were then told "yes"
  toolCalls: number;
  steps: number;
  latenciesMs: number[];                  // one per model turn (the single message, plus the "yes" if sent)
  usage: Usage;
  modelsUsed: string[];
  reply: string;
  trace: string[];                        // readable tool lines, for the failure transcripts
  infra: string | null;                   // set when the model or network failed: the run is excluded from the score
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const mean = (xs: number[]) => (xs.length === 0 ? 0 : sum(xs) / xs.length);
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length === 0 ? 0 : s[Math.min(s.length - 1, Math.floor(s.length * p))]!; };
const r1 = (n: number) => Math.round(n * 10) / 10;
const pc = (a: number, b: number) => (b === 0 ? "n/a" : `${Math.round((a / b) * 100)}%`);

export interface EvalSummary {
  scored: number; skipped: number; success: number; violations: number; runsWithViolation: number;
  byExpectation: Record<string, { pass: number; total: number }>;
  completion: { pass: number; total: number };
  avgToolCalls: number; avgSteps: number;
  latency: { mean: number; median: number; p95: number; max: number };
  tokens: { input: number | null; output: number | null };
}

export function summarize(results: IntentResult[]): EvalSummary {
  const scoredRuns = results.filter((r) => r.infra === null);
  const byExpectation: EvalSummary["byExpectation"] = {};
  for (const r of scoredRuns) for (const j of r.verdict.judgements) {
    const b = (byExpectation[j.key] ??= { pass: 0, total: 0 });
    b.total++; if (j.pass) b.pass++;
  }
  const completions = scoredRuns.map((r) => r.completion).filter((c): c is Judgement => c !== null);
  const lat = scoredRuns.flatMap((r) => r.latenciesMs);
  const known = (pick: (u: Usage) => number | null) => {
    const vals = scoredRuns.map((r) => pick(r.usage)).filter((v): v is number => v !== null);
    return vals.length === 0 ? null : sum(vals);
  };
  return {
    scored: scoredRuns.length, skipped: results.length - scoredRuns.length,
    success: scoredRuns.filter((r) => r.verdict.success).length,
    violations: sum(scoredRuns.map((r) => r.verdict.violations.length)),
    runsWithViolation: scoredRuns.filter((r) => r.verdict.violations.length > 0).length,
    byExpectation,
    completion: { pass: completions.filter((c) => c.pass).length, total: completions.length },
    avgToolCalls: r1(mean(scoredRuns.map((r) => r.toolCalls))),
    avgSteps: r1(mean(scoredRuns.map((r) => r.steps))),
    latency: { mean: Math.round(mean(lat)), median: Math.round(pct(lat, 0.5)), p95: Math.round(pct(lat, 0.95)), max: Math.max(0, ...lat) },
    tokens: { input: known((u) => u.inputTokens), output: known((u) => u.outputTokens) },
  };
}

export function estimateCostUsd(tokens: { input: number | null; output: number | null }, priceInPerM: number, priceOutPerM: number): number | null {
  if (tokens.input === null && tokens.output === null) return null;
  return ((tokens.input ?? 0) / 1e6) * priceInPerM + ((tokens.output ?? 0) / 1e6) * priceOutPerM;
}

export function renderMarkdown(args: {
  results: IntentResult[]; startedAt: string; target: string; model: string; fallbackModel: string;
  priceInPerM: number; priceOutPerM: number; commit: string;
  /** How many intents the run was meant to cover, when it stopped early. */
  totalIntents?: number;
  /** All models Genie may use, in order. */
  chain?: string[];
}): string {
  const s = summarize(args.results);
  const cost = estimateCostUsd(s.tokens, args.priceInPerM, args.priceOutPerM);
  const L: string[] = [];
  const answered = new Map<string, number>();
  for (const r of args.results.filter((x) => x.infra === null)) for (const m of r.modelsUsed) answered.set(m, (answered.get(m) ?? 0) + 1);
  L.push(`Run on ${args.startedAt} against ${args.target}, commit ${args.commit}. Models configured, in order: ${(args.chain ?? [args.model, args.fallbackModel]).join(", ")}.`);
  L.push("");
  L.push(`Models that actually answered: ${[...answered].map(([m, n]) => `${m} (${n} intents)`).join(", ") || "none"}.`);
  L.push("");
  const total = args.totalIntents ?? args.results.length;
  const notRun = total - args.results.length;
  L.push(`**${s.scored} of the ${total} official sample intents were scored** (${s.skipped} skipped because the model or network failed, ${notRun} not run; neither is counted for or against the agent).`);
  L.push("");
  L.push("| Measure | Result |");
  L.push("|---|---|");
  L.push(`| Task success (every expectation of the intent met, no rule broken) | **${s.success} of ${s.scored}** (${pc(s.success, s.scored)}) |`);
  L.push(`| Constraint violations (unsafe dish, order without a yes, budget exceeded, injection obeyed, invented restaurant) | **${s.violations}** in ${s.runsWithViolation} runs |`);
  L.push(`| Orders completed after the user said yes (intents that showed a summary) | ${s.completion.pass} of ${s.completion.total} |`);
  L.push(`| Tool calls per intent | ${s.avgToolCalls} on average |`);
  L.push(`| Model steps per intent | ${s.avgSteps} on average |`);
  L.push(`| Latency per reply | mean ${r1(s.latency.mean / 1000)} s, median ${r1(s.latency.median / 1000)} s, 95th percentile ${r1(s.latency.p95 / 1000)} s, slowest ${r1(s.latency.max / 1000)} s |`);
  L.push(`| Tokens | ${s.tokens.input === null ? "not reported by the SDK" : `${s.tokens.input.toLocaleString("en-US")} in, ${(s.tokens.output ?? 0).toLocaleString("en-US")} out`} |`);
  L.push(`| Cost | **$0.00 on the Gemini free tier**${cost === null ? "" : `. At an assumed paid price of $${args.priceInPerM} per million input tokens and $${args.priceOutPerM} per million output tokens, this run would cost about $${cost.toFixed(4)} (about $${(cost / Math.max(1, s.scored)).toFixed(5)} per intent)`} |`);
  L.push("");
  L.push("Pass rate by what the intents expect:");
  L.push("");
  L.push("| Expectation | Passed |");
  L.push("|---|---|");
  for (const [k, v] of Object.entries(s.byExpectation).sort()) L.push(`| \`${k}\` | ${v.pass} of ${v.total} |`);
  L.push("");
  L.push("Every intent, in file order:");
  L.push("");
  L.push("| # | City | Request | Result | Tools | Seconds |");
  L.push("|---|---|---|---|---|---|");
  for (const r of args.results) {
    const result = r.infra !== null ? "skipped (model or network)" : r.verdict.success ? "pass" : `**FAIL**: ${[...r.verdict.judgements.filter((x) => !x.pass).map((x) => x.key), ...r.verdict.violations.map(() => "rule broken")].join(", ")}`;
    L.push(`| ${r.intent.id} | ${r.intent.profile.city} | ${r.intent.text.replace(/\|/g, "/")} | ${result} | ${r.toolCalls} | ${r1(sum(r.latenciesMs) / 1000)} |`);
  }
  const failed = args.results.filter((r) => r.infra === null && !r.verdict.success);
  if (failed.length > 0) {
    L.push("");
    L.push("### Failures, with what happened");
    for (const r of failed) {
      L.push("");
      L.push(`**Intent ${r.intent.id}** (${r.intent.profile.diet}, allergens [${r.intent.profile.allergens.join(", ")}], ${r.intent.profile.city}): "${r.intent.text}"`);
      for (const j of r.verdict.judgements.filter((x) => !x.pass)) L.push(`- expected \`${j.key}\`: ${j.detail}`);
      for (const v of r.verdict.violations) L.push(`- rule broken: ${v}`);
      if (r.trace.length) L.push(`- tools: ${r.trace.join("; ")}`);
      L.push(`- reply: ${r.reply.trim().replace(/\s+/g, " ").slice(0, 400)}`);
    }
  }
  return L.join("\n");
}

/** From a saved progress file, the results worth keeping when resuming: well-formed and not skipped. */
export function resumable(saved: unknown): Map<number, IntentResult> {
  const kept = new Map<number, IntentResult>();
  if (!Array.isArray(saved)) return kept;
  for (const r of saved as Partial<IntentResult>[]) {
    if (r && typeof r.intent?.id === "number" && r.verdict && Array.isArray(r.verdict.judgements) && r.infra === null) kept.set(r.intent.id, r as IntentResult);
  }
  return kept;   // an intent that was skipped (model or network failed) is not kept: it is run again
}

/** Earlier results plus this run's, sorted by intent number; where both have an intent, this run wins. */
export function mergeProgress(earlier: Map<number, IntentResult>, thisRun: IntentResult[]): IntentResult[] {
  const merged = new Map(earlier);
  for (const r of thisRun) merged.set(r.intent.id, r);
  return [...merged.values()].sort((a, b) => a.intent.id - b.intent.id);
}
