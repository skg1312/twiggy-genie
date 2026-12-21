/**
 * Asks Google which Gemini models YOUR api key can use, then sends each candidate one tiny
 * request to see which actually work on your plan (free-tier limits differ per model).
 * Never prints the key.      npm run gemini:models
 */
export {}; // makes this file a module, so its top-level names stay private

const key = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
if (!key) {
  console.error("GOOGLE_GENERATIVE_AI_API_KEY is not set. Put it in .env (see .env.example).");
  process.exit(1);
}

const BASE = "https://generativelanguage.googleapis.com/v1beta";
const headers = { "x-goog-api-key": key, "content-type": "application/json" };

interface ModelInfo { name: string; displayName?: string; supportedGenerationMethods?: string[] }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function listModels(): Promise<ModelInfo[]> {
  const all: ModelInfo[] = [];
  let pageToken = "";
  for (let page = 0; page < 10; page++) {
    const res = await fetch(`${BASE}/models?pageSize=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`, { headers });
    if (!res.ok) throw new Error(`Listing models failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { models?: ModelInfo[]; nextPageToken?: string };
    all.push(...(body.models ?? []));
    if (!body.nextPageToken) break;
    pageToken = body.nextPageToken;
  }
  return all;
}

async function ping(id: string): Promise<string> {
  const started = Date.now();
  try {
    const res = await fetch(`${BASE}/models/${id}:generateContent`, {
      method: "POST", headers,
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: "Reply with the single word OK." }] }],
        generationConfig: { maxOutputTokens: 64 },
      }),
    });
    const ms = Date.now() - started;
    if (res.ok) return `WORKS   (${ms} ms)`;
    let msg = "";
    try { msg = ((await res.json()) as { error?: { message?: string } }).error?.message ?? ""; } catch { /* ignore */ }
    return `HTTP ${res.status} (${ms} ms) ${msg.replace(/\s+/g, " ").slice(0, 110)}`;
  } catch (e) {
    return `network error: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function main() {
  const models = await listModels();
  const text = models
    .filter((m) => m.name.startsWith("models/gemini") && (m.supportedGenerationMethods ?? []).includes("generateContent"))
    .filter((m) => !/image|tts|audio|live|embedding|robotics|computer-use|learnlm|vision/i.test(m.name))
    .map((m) => m.name.replace("models/", ""))
    .sort();

  console.log(`Your key can see ${text.length} Gemini text models:\n  ${text.join("\n  ")}\n`);

  const candidates = text.filter((n) => /flash/i.test(n)).slice(-8);
  console.log(`Testing ${candidates.length} "flash" models with one tiny request each:\n`);
  for (const id of candidates) {
    console.log(`  ${id.padEnd(40)} ${await ping(id)}`);
    await sleep(1500); // stay well inside free-tier rate limits
  }
  console.log("\nSend me this output (it contains no secrets).");
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });