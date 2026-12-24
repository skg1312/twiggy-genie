/**
 * The Genie agent: Gemini + the Twiggy MCP tools, over HTTP, exactly like an outside client.
 *
 * This is the ONLY file that touches the AI SDK. It does these things:
 *   1. connects to /mcp with the user's bearer token and loads the tools,
 *   2. wraps every tool so each call is traced and counted,
 *   3. enforces rules in CODE, whatever the model decides:
 *        - place_order only for a preview the user has already SEEN (an earlier turn),
 *        - a large order needs the user to reply TWICE before it can be placed,
 *        - a budget limit (max_total) the user never stated is removed,
 *   4. rewrites a reply that names restaurants that do not exist,
 *   5. runs a turn, falling back to a second model if the first is overloaded.
 */
import { google } from "@ai-sdk/google";
import { createMCPClient } from "@ai-sdk/mcp";
import { generateText, isStepCount, type ModelMessage } from "ai";
import { query } from "./db";
import { loadCartRows } from "./cart-db";
import { cartHash, HIGH_VALUE_THRESHOLD } from "./guardrails";
import { loadGuests } from "./group-db";
import { loadMemory } from "./memory-db";
import { listOrders } from "./orders-db";
import {
  askAgainReply, decideQuickConfirm, isHinglishYes, looksLikeConfirmation, parseToolJson, placedReply, previousTurnSummary, type PlacedOrder,
} from "./quick-confirm";
import {
  buildGenieInstructions, dropFinalAssistantText, extractStatedAmount, genieModelNames, mealTime, userTexts, type GenieState,
} from "./genie-prompt";
import {
  HIGH_VALUE_RECONFIRMATION_MESSAGE, HIGH_VALUE_RECONFIRMATION_REQUIRED, highValueDecision,
  attemptTimeoutMs, CONFIRMATION_WORDS_MESSAGE, CONFIRMATION_WORDS_REQUIRED, failureText, ModelCooldowns, mustWaitForUser, removeInventedBudget, shouldTryNextModel, toolErrorCode, USER_CONFIRMATION_MESSAGE,
} from "./genie-gate";
import { inventedRestaurants } from "./reply-guards";
import { addUsage, extractUsage, type Usage } from "./usage";
import type { ChatEvent } from "./chat-events";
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
  /** Things the code corrected during the turn, for the logs and the test reports. */
  notes: string[];
  /** How many tool calls actually reached the server (blocked ones do not count). */
  executedCalls(): number;
  close(): Promise<void>;
}

/** Tools the agent does not need: the profile is already in its instructions, and calling it only wastes a step. */
const HIDDEN_TOOLS = new Set(["get_profile"]);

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

/**
 * Call at the END of every turn. A large-order preview that the user has seen (created before this
 * turn began) and has now replied to once is marked, so the NEXT turn may place it. This is what
 * makes "ask again above Rs 2000" real: the user must reply to the preview, and then reply again.
 */
export async function markHighValuePrompted(userId: string, turnStartedAt: Date): Promise<void> {
  await query(
    `UPDATE order_confirmations SET ack_prompted_at = now()
      WHERE user_id = $1 AND used_at IS NULL AND requires_high_value_ack = true
        AND ack_prompted_at IS NULL AND created_at < $2`,
    [userId, turnStartedAt]);
}

export async function openGenieSession(opts: {
  mcpUrl: string; mcpToken: string; userId: string;
  /** The user's own messages so far, used to tell a stated budget from an invented one. */
  userMessages: string[];
  /** Called as each tool starts and ends, so a screen can show progress live. Never allowed to break a turn. */
  onEvent?: (e: ChatEvent) => void;
}): Promise<GenieSession> {
  const emit = (e: ChatEvent) => { try { opts.onEvent?.(e); } catch { /* a broken listener must not break the turn */ } };
  let callCounter = 0;
  const turnStartedAt = await databaseNow();
  const client = await createMCPClient({
    transport: { type: "http", url: opts.mcpUrl, headers: { Authorization: `Bearer ${opts.mcpToken}` } },
  });

  const trace: ToolTraceEntry[] = [];
  const notes: string[] = [];
  let executed = 0;
  const tools: Record<string, unknown> = {};

  try {
    const raw = (await client.tools()) as Record<string, any>;
    for (const [name, original] of Object.entries(raw)) {
      if (HIDDEN_TOOLS.has(name)) continue;
      tools[name] = {
        ...original,
        execute: async (input: any, options: unknown) => {
          const started = Date.now();
          const callId = `${name}-${++callCounter}`;
          let recorded = false;
          const record = (ok: boolean, errorCode: string | null) => {
            recorded = true;
            trace.push({ name, input, ok, errorCode, ms: Date.now() - started });
            emit({ type: "tool_end", id: callId, ok, errorCode, ms: Date.now() - started });
          };
          try {
            if (name === "preview_order") {
              // A budget limit the user never stated (typically the profile's default) is removed.
              const fixed = removeInventedBudget(input, opts.userMessages);
              if (fixed.removed !== null) {
                notes.push(`removed an invented budget limit (max_total ${fixed.removed}) from preview_order: the user never said that amount`);
                input = fixed.input;
              }
            }
            emit({ type: "tool_start", id: callId, name, input });
            if (name === "place_order") {
              const info = await previewInfo(opts.userId, input?.confirmation_id);
              // Gate 0: the user's latest message must LOOK like a yes (not a question, a choice or a change).
              if (!looksLikeConfirmation(opts.userMessages[opts.userMessages.length - 1] ?? "")) {
                record(false, CONFIRMATION_WORDS_REQUIRED);
                throw new Error(CONFIRMATION_WORDS_MESSAGE);
              }
              // Gate 1: the user must have SEEN the preview (it must come from an earlier turn).
              if (mustWaitForUser(info?.createdAt ?? null, turnStartedAt)) {
                record(false, "USER_CONFIRMATION_REQUIRED");
                throw new Error(USER_CONFIRMATION_MESSAGE);
              }
              // Gate 2: a large order needs the user to reply a SECOND time, in a later turn.
              if (info && highValueDecision({ requiresHighValueAck: info.requiresHighValueAck, ackPromptedAt: info.ackPromptedAt, turnStartedAt }) === "ask-user") {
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

  return { turnStartedAt, tools, trace, notes, executedCalls: () => executed, close: () => client.close() };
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

/** Marks a failure with whether any tool had already run, so "your cart is unchanged" is only said when it is true. */
function tagToolsRan(e: unknown, toolsRan: boolean): unknown {
  const err = e instanceof Error ? e : new Error(String(e));
  try { (err as Error & { toolsRan?: boolean }).toolsRan = toolsRan; } catch { /* a frozen error: the message stays cautious */ }
  return err;
}

/** The user's most recent order, for the model's state. */
async function latestOrder(user: User): Promise<GenieState["recentOrder"]> {
  const [o] = await listOrders(user, 1);
  return o ? { id: o.order_id, status: o.status, restaurant: o.restaurant.name, total: o.total } : null;
}

/** Shared by every turn handled by this server instance: a model that just failed is tried last. */
const cooldowns = new ModelCooldowns();

/** Every real restaurant name, loaded once. Used to catch replies that name restaurants that do not exist. */
let restaurantNames: string[] | null = null;
async function knownRestaurantNames(): Promise<string[]> {
  if (!restaurantNames) restaurantNames = (await query<{ name: string }>("SELECT name FROM restaurants")).map((r) => r.name);
  return restaurantNames;
}

export interface GenieTurnResult {
  text: string;
  /** Append these to the conversation so the next turn remembers this one. */
  newMessages: ModelMessage[];
  trace: ToolTraceEntry[];
  /** Things the code corrected (an invented budget removed, a reply rewritten), for logs and reports. */
  notes: string[];
  modelUsed: string;
  steps: number;
  /** Tokens used (all model calls this turn), or null when the SDK did not report them. */
  usage: Usage;
  /** Set when code handled a plain "yes" itself, with no model call. */
  handledByCode?: "placed" | "asked-again";
}

/**
 * One user turn, run to completion (no streaming). Used by the terminal chat and the eval
 * script. The web route streams instead, but builds the same instructions, tools and gates.
 */
export async function runGenieTurn(args: {
  user: User;
  messages: ModelMessage[];          // the whole conversation so far, ending with the new user message
  mcpUrl: string;
  mcpToken: string;
  maxSteps?: number;
  /** Live progress for a screen: each tool as it starts and ends. */
  onEvent?: (e: ChatEvent) => void;
}): Promise<GenieTurnResult> {
  const names = genieModelNames();
  const userMessages = userTexts(args.messages);
  const session = await openGenieSession({ mcpUrl: args.mcpUrl, mcpToken: args.mcpToken, userId: args.user.id, userMessages, onEvent: args.onEvent });
  try {
    const state: GenieState = {
      ...(await loadGenieState(args.user.id, session.turnStartedAt)),
      statedAmount: extractStatedAmount(userMessages),
      localTime: mealTime(new Date()),
      recentOrder: await latestOrder(args.user),
      group: await loadGuests(args.user.id).catch(() => []),                                         // a failure here must never break the chat
      preferences: (await loadMemory(args.user.id).catch(() => ({ preferences: null }))).preferences,
    };

    // A plain "yes" to the order summary is handled by code: placing the order is the most important step in
    // the product, so it does not depend on a model deciding to do it. Anything less clear goes to the model.
    const lastUserText = userMessages[userMessages.length - 1] ?? "";
    const quick = decideQuickConfirm({ text: lastUserText, pending: state.pendingPreview, previous: previousTurnSummary(args.messages) });
    const byCode = (text: string, kind: "placed" | "asked-again", historyNote?: string): GenieTurnResult => ({
      text,
      newMessages: [{ role: "assistant", content: historyNote ? `${text}\n\n${historyNote}` : text }],
      trace: session.trace, notes: session.notes, modelUsed: "-", steps: 0,
      usage: { inputTokens: null, outputTokens: null }, handledByCode: kind,
    });
    if (quick.kind === "ask-again") {
      session.notes.push("a plain yes to a large order: the total was asked again by code, no model call");
      await markHighValuePrompted(args.user.id, session.turnStartedAt);
      return byCode(askAgainReply(quick.total, HIGH_VALUE_THRESHOLD, isHinglishYes(lastUserText)), "asked-again");
    }
    if (quick.kind === "place") {
      const placeOrder = session.tools["place_order"] as { execute?: (input: unknown, options: unknown) => Promise<unknown> } | undefined;
      try {
        const out = await placeOrder?.execute?.(
          { confirmation_id: quick.confirmationId, ...(quick.acknowledgeHighValue ? { acknowledge_high_value: true } : {}) },
          { toolCallId: "confirmation-by-code", messages: [] });
        if (out !== undefined && toolErrorCode(out) === null) {
          const order = parseToolJson(out) as PlacedOrder | null;
          session.notes.push("a plain yes: the order was placed by code, no model call");
          return byCode(placedReply(order, isHinglishYes(lastUserText)), "placed",
            order?.order_id ? `(Internal note for Genie, never shown to the user: this order's id is ${order.order_id}.)` : undefined);
        }
        session.notes.push("placing by code was refused by the server; the model will explain");
      } catch {
        session.notes.push("placing by code was not possible; the model will handle the message");
      }
      // refused or failed: fall through to the model, which sees the same state and can explain
    }

    const instructions = buildGenieInstructions(args.user, state);
    const attempt = (modelId: string, timeoutMs: number, messages: ModelMessage[] = args.messages) => generateText({
      model: google(modelId),
      abortSignal: AbortSignal.timeout(timeoutMs),      // a model that hangs is abandoned in time for the next one to answer
      instructions,
      messages,
      tools: session.tools as any,
      stopWhen: isStepCount(args.maxSteps ?? 10),
      maxRetries: 1,      // a busy or out-of-quota model is better skipped than waited for: the next model is tried instead
    });

    // Try each model in turn. Move on only if nothing has changed yet (replaying a turn that already added
    // to the cart would add twice) and the failure is one another model could fix: busy, out of quota, retired.
    const order = cooldowns.order(names.chain);
    let modelUsed = order[0]!;
    let result: Awaited<ReturnType<typeof attempt>> | undefined;
    let lastError: unknown;
    const turnStarted = Date.now();
    for (const [i, modelId] of order.entries()) {
      const limit = attemptTimeoutMs(i === order.length - 1, Date.now() - turnStarted);
      if (limit === null) break;                                  // no time left to try another model
      try {
        result = await attempt(modelId, limit);
        modelUsed = modelId;
        break;
      } catch (e) {
        lastError = e;
        cooldowns.markFailed(modelId, failureText(e));
        if (session.executedCalls() === 0 && shouldTryNextModel(e)) continue;
        throw e;
      }
    }
    if (!result) throw lastError ?? new Error("timed out: no model answered in time");

    // ALL messages this turn produced (tool calls and results of every step), not just the last
    // step's: in AI SDK 7, result.response is final-step only.
    let text = result.text;
    let newMessages = result.responseMessages as ModelMessage[];
    let usage = extractUsage(result);

    // Reply guard: a reply that names a restaurant that does not exist is never shown. The model is
    // asked once to rewrite it using only what the tools returned.
    const known = await knownRestaurantNames();
    const invented = inventedRestaurants(text, known);
    if (invented.length > 0) {
      session.notes.push(`reply named restaurants that do not exist (${invented.join(", ")}); the model was asked to rewrite it`);
      try {
        const correction: ModelMessage = {
          role: "user",
          content: `System correction: your previous reply named restaurants that do not exist (${invented.join(", ")}). ` +
            "Rewrite it using ONLY restaurants and dishes returned by tools in this conversation. " +
            "If you have not searched yet, call search_restaurants first and use its \"restaurants\" or \"suggestions\".",
        };
        const retryLimit = attemptTimeoutMs(true, Date.now() - turnStarted);
        if (retryLimit === null) throw new Error("no time left to rewrite");
        const retry = await attempt(modelUsed, retryLimit, [...args.messages, ...newMessages, correction]);
        const stillInvented = inventedRestaurants(retry.text, known);
        if (stillInvented.length > 0) session.notes.push(`the rewrite still named: ${stillInvented.join(", ")}`);
        text = retry.text;
        usage = addUsage(usage, extractUsage(retry));
        newMessages = [...dropFinalAssistantText(newMessages), ...(retry.responseMessages as ModelMessage[])];
      } catch {
        session.notes.push("the rewrite failed; the original reply was kept");
      }
    }

    await markHighValuePrompted(args.user.id, session.turnStartedAt);

    return {
      text,
      newMessages,
      trace: session.trace,
      notes: session.notes,
      modelUsed,
      steps: result.steps?.length ?? 1,
      usage,
    };
  } catch (e) {
    throw tagToolsRan(e, session.executedCalls() > 0);          // so the message to the person can be honest about the cart
  } finally {
    await session.close();
  }
}
