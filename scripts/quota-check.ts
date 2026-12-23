/**
 * Shows exactly where you stand with Google's free-tier limits: one tiny request per model, printing the
 * real answer. Costs a handful of requests, so run it sparingly.
 *
 *   npm run quota:check
 */
import { failureText, quotaKind, quotaName } from "../src/lib/genie-gate";
import { genieModelNames } from "../src/lib/genie-prompt";

export {}; // makes this file a module, so its top-level names stay private

const key = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
if (!key) { console.error("GOOGLE_GENERATIVE_AI_API_KEY is not set. Put it in .env."); process.exit(1); }

const names = genieModelNames();
const MODELS = names.chain;

async function ping(model: string): Promise<string> {
  const started = Date.now();
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST", headers: { "x-goog-api-key": key!, "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with OK." }] }], generationConfig: { maxOutputTokens: 16 } }),
      signal: AbortSignal.timeout(30_000),
    });
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    if (res.ok) return `WORKS (${secs} s)`;
    const body = await res.text();
    const text = failureText({ message: `HTTP ${res.status}`, responseBody: body });
    const kind = quotaKind(text);
    const limit = /"quotaValue"\s*:\s*"?(\d+)/.exec(body)?.[1];
    const retry = /"retryDelay"\s*:\s*"([^"]+)"/.exec(body)?.[1];
    if (kind) return `OUT OF QUOTA: ${kind === "daily" ? "DAILY limit" : kind === "minute" ? "per-minute limit" : "limit"}${quotaName(text) ? ` (${quotaName(text)})` : ""}${limit ? `, allowance ${limit}` : ""}${retry ? `, retry in ${retry}` : ""}`;
    return `HTTP ${res.status}: ${body.replace(/\s+/g, " ").slice(0, 140)}`;
  } catch (e) {
    return `could not reach Google: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function main() {
  console.log("One tiny request per model:\n");
  for (const m of MODELS) {
    console.log(`  ${m.padEnd(28)} ${await ping(m)}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  console.log("\nA DAILY limit clears when Google's day rolls over (midnight Pacific time, about 1:30 PM in India).");
  console.log("A per-minute limit clears in about a minute.");
}
main();
