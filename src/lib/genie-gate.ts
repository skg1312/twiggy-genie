/**
 * Code-level rules for the Genie agent that do not depend on what the model decides.
 * Pure functions: the database lookups are passed in, so everything here is unit-testable.
 */

export const USER_CONFIRMATION_REQUIRED = "USER_CONFIRMATION_REQUIRED";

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

/** Is this model/API failure worth retrying on another model? (overload, quota, 5xx, timeouts) */
export function isTransientModelError(e: unknown): boolean {
  const any = e as { statusCode?: number; status?: number; cause?: { statusCode?: number }; message?: string } | null;
  const status = any?.statusCode ?? any?.status ?? any?.cause?.statusCode;
  if (typeof status === "number" && [408, 429, 500, 502, 503, 504].includes(status)) return true;
  const msg = String(any?.message ?? e);
  return /high demand|overloaded|unavailable|quota|rate.?limit|timed? ?out|timeout|try again later/i.test(msg);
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