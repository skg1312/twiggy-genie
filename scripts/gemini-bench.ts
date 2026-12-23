/**
 * Benchmarks candidate Gemini models on the two things Genie needs from its model:
 *   1. SPEED: how long one call takes (an order needs several calls)
 *   2. JUDGEMENT: a clear request must trigger a tool call with sensible arguments;
 *      a vague request must be answered with a QUESTION and no tool call.
 * Every request has a hard 30 s timeout. Never prints the key.      npm run gemini:bench
 */
export {}; // makes this file a module, so its top-level names stay private

const key = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
if (!key) { console.error("GOOGLE_GENERATIVE_AI_API_KEY is not set. Put it in .env."); process.exit(1); }

const BASE = "https://generativelanguage.googleapis.com/v1beta";
const TIMEOUT_MS = 30_000;
const PAUSE_MS = 4_000; // free tiers allow only a few requests per minute

const MODELS = [
  "gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-2.5-flash-lite",
  "gemini-2.5-flash", "gemini-3-flash-preview", "gemini-3.5-flash",
];

const SYSTEM =
  "You are Genie, a food-ordering assistant. Use the tools to find food; never invent restaurants or dishes. " +
  "If the request is too vague to search (no cuisine, taste, budget or dish), ask ONE short clarifying question instead of calling a tool.";

const TOOLS = [{
  functionDeclarations: [{
    name: "search_restaurants",
    description: "Find open restaurants and dishes. All filters are optional.",
    parameters: {
      type: "OBJECT",
      properties: {
        cuisine: { type: "STRING", description: "e.g. Chinese, North Indian" },
        veg_only: { type: "BOOLEAN" },
        max_price: { type: "NUMBER", description: "Max price of one dish in rupees" },
        min_spice: { type: "INTEGER", description: "0-5. Use 3 or more for spicy" },
        max_eta_minutes: { type: "NUMBER", description: "Max minutes until delivery" },
        query: { type: "STRING", description: "Text in the dish name" },
      },
    },
  }],
}];

const SCENARIOS = [
  { name: "clear request", text: "Order something spicy under 300 that arrives in 30 minutes, I am vegetarian", expect: "tool" as const },
  { name: "vague request", text: "something nice", expect: "question" as const },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(model: string, userText: string): Promise<string> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetch(`${BASE}/models/${model}:generateContent`, {
      method: "POST", signal: ctl.signal,
      headers: { "x-goog-api-key": key!, "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        tools: TOOLS,
        generationConfig: { maxOutputTokens: 1024 },
      }),
    });
    const secs = ((Date.now() - started) / 1000).toFixed(1).padStart(5);
    if (!res.ok) {
      let msg = ""; try { msg = ((await res.json()) as any).error?.message ?? ""; } catch { /* ignore */ }
      return `${secs}s  HTTP ${res.status} ${msg.replace(/\s+/g, " ").slice(0, 70)}`;
    }
    const body: any = await res.json();
    const parts: any[] = body.candidates?.[0]?.content?.parts ?? [];
    const call = parts.find((p) => p.functionCall)?.functionCall;
    const text = parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join(" ").replace(/\s+/g, " ").trim();
    if (call) return `${secs}s  TOOL ${call.name} ${JSON.stringify(call.args ?? {})}`;
    return `${secs}s  TEXT "${text.slice(0, 80)}"${text.includes("?") ? "  (asks a question)" : ""}`;
  } catch (e) {
    const secs = ((Date.now() - started) / 1000).toFixed(1).padStart(5);
    return `${secs}s  ${ctl.signal.aborted ? "TIMEOUT (over 30 s: too slow for a chat)" : "network error"}`;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  console.log(`Benchmarking ${MODELS.length} models x ${SCENARIOS.length} scenarios (about ${Math.ceil((MODELS.length * SCENARIOS.length * PAUSE_MS) / 60000)}+ minutes)\n`);
  for (const model of MODELS) {
    console.log(model);
    for (const s of SCENARIOS) {
      console.log(`  ${s.name.padEnd(14)} ${await run(model, s.text)}`);
      await sleep(PAUSE_MS);
    }
  }
  console.log("\nSend me this output (it contains no secrets).");
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
