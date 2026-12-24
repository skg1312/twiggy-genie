/**
 * Code-level rules for the Genie agent that do not depend on what the model decides.
 * Pure functions: the database lookups are passed in, so everything here is unit-testable.
 */

export const USER_CONFIRMATION_REQUIRED = "USER_CONFIRMATION_REQUIRED";

export const CONFIRMATION_WORDS_REQUIRED = "CONFIRMATION_WORDS_REQUIRED";
export const CONFIRMATION_WORDS_MESSAGE =
  `${CONFIRMATION_WORDS_REQUIRED}: the user's latest message does not clearly say yes (it may be a question, a choice or a change). ` +
  "Do not place the order. Say briefly what you understood, show the order summary again if it helps, and ask: " +
  "'Shall I place this order? Reply yes to confirm.' Then stop.";

export const USER_CONFIRMATION_MESSAGE =
  `${USER_CONFIRMATION_REQUIRED}: this preview was created during the current turn, so the user has not seen it yet. ` +
  "Show the preview to the user in your reply (items, total, ETA, delivery address, warnings), ask 'Shall I place this order?', " +
  "and stop. Do not call place_order until the user replies.";

/**
 * "Always shows a cart preview and waits for yes before ordering", enforced in code.
 *
 * A confirmation created DURING the current turn cannot have been read by the user, because
 * the user's last message came before it. So place_order is refused for it. A confirmation
 * from an earlier turn (the user saw it and has now replied) is allowed through; the server
 * then does its own checks (belongs to this user, unused, unexpired, cart unchanged).
 *
 * `previewCreatedAt` is null when the id is unknown: let the server answer that, with its
 * own clear CONFIRMATION_INVALID error.
 */
export function mustWaitForUser(previewCreatedAt: Date | null, turnStartedAt: Date): boolean {
  return previewCreatedAt !== null && previewCreatedAt.getTime() >= turnStartedAt.getTime();
}

export const HIGH_VALUE_RECONFIRMATION_REQUIRED = "HIGH_VALUE_RECONFIRMATION_REQUIRED";

export const HIGH_VALUE_RECONFIRMATION_MESSAGE =
  `${HIGH_VALUE_RECONFIRMATION_REQUIRED}: this order is above the large-order limit, so the user must confirm the exact total a SECOND time. ` +
  "Tell the user the exact total, ask them to confirm it, and stop. Only after the user's NEXT message clearly confirms that total " +
  "may you call place_order again, with acknowledge_high_value=true.";

/**
 * "Asks again above 2000", enforced in code. For a large order the user must reply to the preview
 * (turn 1) and then reply AGAIN (turn 2) before place_order may go through.
 *
 * At the END of every turn in which the user replied to an unanswered large-order preview, we record
 * the time (ack_prompted_at), whether or not the model happened to ask by itself. Only on a LATER
 * turn is the order allowed through to the server, whose own check then needs acknowledge_high_value=true.
 *
 *   not a large order                          -> allow
 *   recorded in an EARLIER turn                -> allow
 *   not recorded yet, or recorded this turn    -> ask the user again
 */
export function highValueDecision(a: {
  requiresHighValueAck: boolean;
  ackPromptedAt: Date | null;
  turnStartedAt: Date;
}): "allow" | "ask-user" {
  if (!a.requiresHighValueAck) return "allow";
  if (a.ackPromptedAt !== null && a.ackPromptedAt.getTime() < a.turnStartedAt.getTime()) return "allow";
  return "ask-user";
}

/** Is this model/API failure worth retrying on another model? (overload, quota, 5xx, timeouts) */
export function isTransientModelError(e: unknown): boolean {
  const any = e as { statusCode?: number; status?: number; cause?: { statusCode?: number }; lastError?: { statusCode?: number }; message?: string } | null;
  const status = any?.statusCode ?? any?.status ?? any?.cause?.statusCode ?? any?.lastError?.statusCode;
  if (typeof status === "number" && [408, 429, 500, 502, 503, 504].includes(status)) return true;
  const msg = failureText(e) || String(any?.message ?? e);          // the SDK wraps the real reason inside a retry error
  return /high demand|overloaded|unavailable|quota|rate.?limit|timed? ?out|timeout|aborted|try again later/i.test(msg);
}

/** The error code inside an MCP tool result (our tools return {error:{code,message}} as JSON text). */
export function toolErrorCode(output: unknown): string | null {
  const o = output as { isError?: boolean; content?: { type?: string; text?: string }[] } | null;
  if (!o || o.isError !== true) return null;
  try {
    const parsed = JSON.parse(o.content?.[0]?.text ?? "null") as { error?: { code?: string } } | null;
    return parsed?.error?.code ?? "TOOL_ERROR";
  } catch {
    return "TOOL_ERROR";
  }
}

/**
 * "Never invent a budget limit", enforced in code. If the model passes a max_total to preview_order
 * that appears nowhere in the user's own messages (typically the profile's default budget), that
 * limit is removed. A real limit always appears in the user's words, whatever the phrasing
 * ("under 300", "I have 500 rupees"), so a real limit is never removed.
 */
export function removeInventedBudget(
  input: unknown, userMessages: string[],
): { input: unknown; removed: number | null } {
  const o = input as { max_total?: unknown } | null;
  if (!o || typeof o !== "object" || o.max_total === undefined || o.max_total === null) return { input, removed: null };
  const said = userMessages.join(" ");
  if (said.includes(String(o.max_total))) return { input, removed: null };
  const { max_total, ...rest } = o as Record<string, unknown>;
  return { input: rest, removed: Number(max_total) };
}

/**
 * Is a model failure a quota problem, and which kind? "minute" clears in about a minute; "daily" clears
 * only when the day's quota resets, so waiting a few minutes is pointless. null means: not a quota problem.
 */
export function quotaKind(message: string): "daily" | "minute" | "quota" | null {
  if (!/quota|rate.?limit|429|resource.?exhausted|too many requests|exceeded your current/i.test(message)) return null;
  if (/per.?day|daily|PerDay/i.test(message)) return "daily";
  if (/per.?minute|PerMinute|retry (?:in|after)/i.test(message)) return "minute";
  return "quota";
}

/**
 * Everything a model failure says, joined. The AI SDK wraps the real reason ("per day", the quota name)
 * inside a retry error, so the top-level message alone often hides it.
 */
export function failureText(e: unknown): string {
  const o = e as { message?: unknown; responseBody?: unknown; lastError?: { message?: unknown; responseBody?: unknown }; cause?: { message?: unknown; responseBody?: unknown } } | null;
  const parts: string[] = [];
  for (const v of [o?.message, o?.responseBody, o?.lastError?.message, o?.lastError?.responseBody, o?.cause?.message, o?.cause?.responseBody]) {
    if (typeof v === "string" && v.trim()) parts.push(v.replace(/\s+/g, " ").trim());
  }
  if (parts.length === 0 && typeof e === "string") parts.push(e);
  return [...new Set(parts)].join(" | ");
}

/** The name of the quota that was hit, such as GenerateRequestsPerDayPerProjectPerModel-FreeTier, or null. */
export function quotaName(text: string): string | null {
  return /\b[A-Za-z]*Per(?:Day|Minute)[A-Za-z-]*/.exec(text)?.[0] ?? null;
}

/**
 * Should the agent try the next model in its chain? Yes when this one is busy, out of quota, or no longer
 * exists. Never for a bad request or a bad key: another model would not fix those.
 */
export function shouldTryNextModel(e: unknown): boolean {
  if (isTransientModelError(e)) return true;
  const text = failureText(e);
  const status = (e as { statusCode?: number; lastError?: { statusCode?: number } } | null);
  return status?.statusCode === 404 || status?.lastError?.statusCode === 404
    || /no longer available|is not found for API version|model .{0,60}not found/i.test(text);
}

/**
 * Remembers which models just failed, so the next turn goes straight to one that works instead of
 * spending a request, and several seconds, on a model known to be out of quota. A model that is out of
 * quota for the DAY is skipped for 15 minutes; one that is busy for 20 seconds. A model on cooldown is
 * moved to the END of the list, never removed: if every model is cooling down, they are all still tried.
 */
export class ModelCooldowns {
  private until = new Map<string, number>();
  constructor(private now: () => number = Date.now) {}

  /** Records a failure of a model, given everything the failure said. */
  markFailed(modelId: string, failure: string): void {
    const kind = quotaKind(failure);
    const ms = kind === "daily" ? 15 * 60_000
      : kind !== null ? 60_000
      : /timed? ?out|timeout|aborted/i.test(failure) ? 120_000       // a model that hangs costs a whole attempt: avoid it for two minutes
      : /high demand|overloaded|unavailable|\b503\b/i.test(failure) ? 20_000
      : 0;
    if (ms > 0) this.until.set(modelId, this.now() + ms);
  }

  isCoolingDown(modelId: string): boolean {
    return (this.until.get(modelId) ?? 0) > this.now();
  }

  /** The models in the order to try them: those not cooling down first (in their original order), then the rest. */
  order(chain: string[]): string[] {
    return [...chain.filter((m) => !this.isCoolingDown(m)), ...chain.filter((m) => this.isCoolingDown(m))];
  }
}

/** A turn must finish well inside the 60 seconds the route is allowed to run. */
export const TURN_BUDGET_MS = 52_000;
export const MODEL_ATTEMPT_MS = 30_000;
const MIN_ATTEMPT_MS = 6_000;

/**
 * How long this model may take, or null when there is no time left to try another one. A model that is not the
 * last gets at most 30 seconds, so a stuck one is abandoned in time for the next to answer; the last may use
 * whatever remains of the turn's budget.
 */
export function attemptTimeoutMs(isLast: boolean, elapsedMs: number): number | null {
  const remaining = TURN_BUDGET_MS - elapsedMs;
  if (remaining < MIN_ATTEMPT_MS) return null;
  return isLast ? remaining : Math.min(MODEL_ATTEMPT_MS, remaining);
}
