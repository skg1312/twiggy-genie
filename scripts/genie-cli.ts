/**
 * Chat with Genie from the terminal. Creates a throwaway user, talks to a running server's
 * /mcp endpoint exactly like the web app will, and shows every tool call.
 *
 *   npm run genie -- --url https://your-app.vercel.app --diet veg --allergens peanut --city Bengaluru --budget 500
 *   npm run genie -- --say "something spicy under 300 in 30 minutes" --say "yes"     (scripted, non-interactive)
 *
 * The database is shared with the deployed app, so any server URL works.
 */
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import type { ModelMessage } from "ai";
import { closePool } from "../src/lib/db";
import { parseProfile } from "../src/lib/profile";
import { createEvalUser, deleteUser, listCities } from "../src/lib/users";
import { runGenieTurn } from "../src/lib/genie";

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: "string", default: "http://localhost:3000" },
      diet: { type: "string", default: "veg" },
      allergens: { type: "string", default: "peanut" },
      city: { type: "string", default: "Bengaluru" },
      budget: { type: "string", default: "500" },
      say: { type: "string", multiple: true },
      keep: { type: "boolean", default: false },
    },
  });

  const parsed = parseProfile({
    diet: values.diet, city: values.city, budget: Number(values.budget),
    allergens: (values.allergens ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  }, await listCities());
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));

  const { user, token } = await createEvalUser(parsed.profile);
  const mcpUrl = `${values.url!.replace(/\/$/, "")}/mcp`;
  console.log(`Genie test user: ${user.diet}, allergens [${user.allergens.join(", ")}], ${user.city}, budget ${user.default_budget}`);
  console.log(`MCP endpoint:    ${mcpUrl}\n`);

  const messages: ModelMessage[] = [];
  const scripted = values.say ?? [];
  const rl = scripted.length === 0 ? createInterface({ input: process.stdin, output: process.stdout }) : null;

  try {
    for (let i = 0; ; i++) {
      const line = scripted.length > 0 ? scripted[i] : (await rl!.question("you> ")).trim();
      if (!line || /^(exit|quit)$/i.test(line)) break;
      if (scripted.length > 0) console.log(`you> ${line}`);

      messages.push({ role: "user", content: line });
      const started = Date.now();
      const turn = await runGenieTurn({ user, messages, mcpUrl, mcpToken: token });
      for (const t of turn.trace) {
        console.log(`  [tool] ${t.name} ${JSON.stringify(t.input)} -> ${t.ok ? "ok" : `ERROR ${t.errorCode}`} (${t.ms} ms)`);
      }
      console.log(`genie> ${turn.text.trim()}`);
      console.log(`  (${turn.modelUsed}, ${turn.steps} step(s), ${((Date.now() - started) / 1000).toFixed(1)} s)\n`);
      messages.push(...turn.newMessages);
    }
  } finally {
    rl?.close();
    if (!values.keep) await deleteUser(user.id);
    await closePool();
  }
}

main().catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    const cause = (e as { cause?: { code?: string; message?: string } } | null)?.cause;
    if (cause) console.error("  cause:", cause.code ?? "", cause.message ?? "");
    await closePool();
    process.exit(1);
  });