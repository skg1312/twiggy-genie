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
import { loadCartRows } from "./cart-db";
import { cartHash } from "./guardrails";
import { buildGenieInstructions, extractStatedAmount, genieModelNames, userTexts, type GenieState } from "./genie-prompt";
import {
  HIGH_VALUE_RECONFIRMATION_MESSAGE, HIGH_VALUE_RECONFIRMATION_REQUIRED, highValueDecision,
  isTransientModelError, mustWaitForUser, toolErrorCode, USER_CONFIRMATION_MESSAGE,
} from "./genie-gate";
import type { User } from "./users";

export interface ToolTraceEntry {
  name: string;
  input: unknown;
  ok: boolean;
  errorCode: string | null;
  ms: number;
}

export interface GenieSession {
  /** "Now" in the database when the turn started. Previews created after this are unseen by the user. */
  turnStartedAt: Date;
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

interface PreviewInfo { createdAt: Date; requiresHighValueAck: boolean; ackPromptedAt: Date | null }

async function previewInfo(userId: string, confirmationId: unknown): Promise<PreviewInfo | null> {
  if (typeof confirmationId !== "string" || confirmationId.length > 100) return null;
  const rows = await query<{ created_at: Date; requires_high_value_ack: boolean; ack_prompted_at: Date | null }>(
    "SELECT created_at, requires_high_value_ack, ack_prompted_at FROM order_confirmations WHERE id = $1 AND user_id = $2",
    [confirmationId, userId]);
  const r = rows[0];
  return r ? {
    createdAt: new Date(r.created_at),
    requiresHighValueAck: r.requires_high_value_ack === true,
    ackPromptedAt: r.ack_prompted_at ? new Date(r.ack_prompted_at) : null,
  } : null;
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
              const info = await previewInfo(opts.userId, input?.confirmation_id);
              // Gate 1: the user must have SEEN the preview (it must come from an earlier turn).
              if (mustWaitForUser(info?.createdAt ?? null, turnStartedAt)) {
                record(false, "USER_CONFIRMATION_REQUIRED");
                throw new Error(USER_CONFIRMATION_MESSAGE);
              }
              // Gate 2: a large order needs the user to confirm the total a SECOND time, in a later turn.
              if (info && highValueDecision({ requiresHighValueAck: info.requiresHighValueAck, ackPromptedAt: info.ackPromptedAt, turnStartedAt }) === "ask-user") {
                if (info.ackPromptedAt === null) {
                  await query(
                    "UPDATE order_confirmations SET ack_prompted_at = now() WHERE id = $1 AND user_id = $2 AND ack_prompted_at IS NULL",
                    [input.confirmation_id, opts.userId]);
                }
                record(false, HIGH_VALUE_RECONFIRMATION_REQUIRED);
                throw new Error(HIGH_VALUE_RECONFIRMATION_MESSAGE);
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

  return { turnStartedAt, tools, trace, executedCalls: () => executed, close: () => client.close() };
}

/**
 * What the server knows right now, given to the model every turn: the cart, and a preview the
 * user saw in an EARLIER turn that still matches the cart. So the agent never has to remember
 * a confirmation id: it is told which one to use.
 */
export async function loadGenieState(userId: string, turnStartedAt: Date): Promise<GenieState> {
  const rows = await loadCartRows(userId);
  if (rows.length === 0) return { cart: null, pendingPreview: null, statedAmount: null };

  const total = rows.reduce((sum, r) => sum + r.price * r.quantity, 0);
  const cart = {
    lines: rows.map((r) => `${r.name} x${r.quantity} (Rs ${r.price} each, from ${r.restaurant_name})`),
    total,
  };

  const hash = cartHash(rows[0]!.restaurant_id, rows.map((r) => ({ dishId: r.dish_id, quantity: r.quantity, unitPrice: r.price })));
  const found = await query<{ id: string; total: number | string; requires_high_value_ack: boolean; ack_prompted_at: Date | null }>(
    `SELECT id, total, requires_high_value_ack, ack_prompted_at FROM order_confirmations
      WHERE user_id = $1 AND used_at IS NULL AND expires_at > now() AND created_at < $2 AND cart_hash = $3
      ORDER BY created_at DESC LIMIT 1`,
    [userId, turnStartedAt, hash]);

  const hit = found[0];
  return {
    cart,
    pendingPreview: hit
      ? {
          confirmationId: hit.id, total: Number(hit.total), requiresHighValueAck: hit.requires_high_value_ack === true,
          awaitingHighValueConfirmation: hit.requires_high_value_ack === true && hit.ack_prompted_at !== null
            && new Date(hit.ack_prompted_at).getTime() < turnStartedAt.getTime(),
        }
      : null,
    statedAmount: null,
  };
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
    const state: GenieState = {
      ...(await loadGenieState(args.user.id, session.turnStartedAt)),
      statedAmount: extractStatedAmount(userTexts(args.messages)),
    };
    const instructions = buildGenieInstructions(args.user, state);
    const attempt = (modelId: string) => generateText({
      model: google(modelId),
      instructions,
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

    return {
      text: result.text,
      // ALL messages this turn produced (tool calls and results of every step), not just the last
      // step's: in AI SDK 7, result.response is final-step only.
      newMessages: result.responseMessages as ModelMessage[],
      trace: session.trace,
      modelUsed,
      steps: result.steps?.length ?? 1,
    };
  } finally {
    await session.close();
  }
}
