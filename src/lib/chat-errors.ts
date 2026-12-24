/** What the person sees when a turn fails. Plain words; never a stack trace, a key or an internal message. */
import { failureText, isTransientModelError, quotaKind } from "./genie-gate";

export function friendlyChatError(e: unknown): string {
  // Only say "unchanged" when no tool had run. If one had, the person must know to look.
  const toolsRan = (e as { toolsRan?: boolean } | null)?.toolsRan === true;
  const cart = toolsRan ? "Part of your request may already have gone through, so please check your cart before trying again." : "Your cart is unchanged.";
  if (quotaKind(failureText(e)) !== null) {
    return `Genie has reached its AI usage limit for now, so it cannot answer right now. Please try again later. ${cart}`;
  }
  return isTransientModelError(e)
    ? `Genie is busy right now. Please try again in a moment.${toolsRan ? ` ${cart}` : ""}`
    : `Something went wrong on our side. ${cart} Please try again.`;
}

/**
 * The address the chat uses to call this app's own /mcp endpoint. APP_URL wins when it is a plain
 * origin; otherwise the address of the request itself. Forwarding headers are never used, so a
 * forged header cannot send the user's token to another server.
 */
export function appOrigin(requestUrl: string, appUrlEnv: string | undefined): string {
  if (appUrlEnv) {
    try {
      const u = new URL(appUrlEnv);
      if ((u.protocol === "https:" || u.protocol === "http:") && u.pathname === "/" && !u.search && !u.username) return u.origin;
    } catch { /* fall through to the request's own origin */ }
  }
  return new URL(requestUrl).origin;
}
