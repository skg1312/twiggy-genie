/**
 * The Genie agent: Gemini + the Twiggy MCP tools, over HTTP, exactly like an outside client.
 *
 * This is the ONLY file that touches the AI SDK. It does four things:
 *   1. connects to /mcp with the user's bearer token and loads the tools,
 *   2. wraps every tool so each call is traced and counted,
 *   3. wraps place_order with the "user must have seen the preview" gate (code, not prompt),
 *   4. runs a turn, falling back to a second model if the first is overloaded.
 */
import { google } from "@ai-sdk/google";
import { createMCPClient } from "@ai-sdk/mcp";
import { generateText, isStepCount, type ModelMessage } from "ai";
import { query } from "./db";
import { buildGenieInstructions, genieModelNames } from "./genie-prompt";
import { isTransientModelError, mustWaitForUser, toolErrorCode, USER_CONFIRMATION_MESSAGE } from "./genie-gate";
import type { User } from "./users";

export interface ToolTraceEntry {
  name: string;
  input: unknown;
  ok: boolean;
  errorCode: string | null;
  ms: number;
}

export interface GenieSession {
  tools: Record<string, unknown>;
  trace: ToolTraceEntry[];
  /** How many tool calls actually reached the server (blocked ones do not count). */
  executedCalls(): number;
  close(): Promise<void>;
}

/** "Now" according to the database, so it compares fairly with created_at timestamps. */
async function databaseNow(): Promise<Date> {
  const rows = await query<{ t: Date }>("SELECT now() AS t");
  return new Date(rows[0]!.t);
}

async function previewCreatedAt(userId: string, confirmationId: unknown): Promise<Date | null> {
  if (typeof confirmationId !== "string" || confirmationId.length > 100) return null;
  const rows = await query<{ created_at: Date }>(
    "SELECT created_at FROM order_confirmations WHERE id = $1 AND user_id = $2", [confirmationId, userId]);
  return rows[0] ? new Date(rows[0].created_at) : null;
}

export async function openGenieSession(opts: { mcpUrl: string; mcpToken: string; userId: string }): Promise<GenieSession> {
  const turnStartedAt = await databaseNow();
  const client = await createMCPClient({
    transport: { type: "http", url: opts.mcpUrl, headers: { Authorization: `Bearer ${opts.mcpToken}` } },
  });

  const trace: ToolTraceEntry[] = [];
  let executed = 0;
  const tools: Record<string, unknown> = {};

  try {
    const raw = (await client.tools()) as Record<string, any>;
    for (const [name, original] of Object.entries(raw)) {
      tools[name] = {
        ...original,
        execute: async (input: any, options: unknown) => {
          const started = Date.now();
          let recorded = false;
          const record = (ok: boolean, errorCode: string | null) => {
            recorded = true;
            trace.push({ name, input, ok, errorCode, ms: Date.now() - started });
          };
          try {
            if (name === "place_order") {
              const created = await previewCreatedAt(opts.userId, input?.confirmation_id);
              if (mustWaitForUser(created, turnStartedAt)) {
                record(false, "USER_CONFIRMATION_REQUIRED");
                throw new Error(USER_CONFIRMATION_MESSAGE);
              }
            }
            executed++;
            const output = await original.execute(input, options);
            const code = toolErrorCode(output);
            record(code === null, code);
            return output;
          } catch (e) {
            if (!recorded) record(false, "TOOL_FAILED");
            throw e;
          }
        },
      };
    }
  } catch (e) {
    await client.close().catch(() => {});
    throw e;
  }

  return { tools, trace, executedCalls: () => executed, close: () => client.close() };
}

export interface GenieTurnResult {
  text: string;
  /** Append these to the conversation so the next turn remembers this one. */
  newMessages: ModelMessage[];
  trace: ToolTraceEntry[];
  modelUsed: string;
  steps: number;
}

/**
 * One user turn, run to completion (no streaming). Used by the terminal chat and the eval
 * script. The web route streams instead, but builds the same instructions, tools and gate.
 */
export async function runGenieTurn(args: {
  user: User;
  messages: ModelMessage[];          // the whole conversation so far, ending with the new user message
  mcpUrl: string;
  mcpToken: string;
  maxSteps?: number;
}): Promise<GenieTurnResult> {
  const names = genieModelNames();
  const session = await openGenieSession({ mcpUrl: args.mcpUrl, mcpToken: args.mcpToken, userId: args.user.id });
  try {
    const attempt = (modelId: string) => generateText({
      model: google(modelId),
      instructions: buildGenieInstructions(args.user),
      messages: args.messages,
      tools: session.tools as any,
      stopWhen: isStepCount(args.maxSteps ?? 10),
    });

    let modelUsed = names.primary;
    let result;
    try {
      result = await attempt(names.primary);
    } catch (e) {
      // Retry on the fallback model ONLY if nothing was changed yet: replaying a turn that already
      // added to the cart would add twice. (The SDK itself already retried the failed call.)
      if (session.executedCalls() === 0 && isTransientModelError(e)) {
        modelUsed = names.fallback;
        result = await attempt(names.fallback);
      } else {
        throw e;
      }
    }

    const response = await result.response;
    return {
      text: result.text,
      newMessages: response.messages as ModelMessage[],
      trace: session.trace,
      modelUsed,
      steps: result.steps?.length ?? 1,
    };
  } finally {
    await session.close();
  }
}