/**
 * Passes a message from the dashboard to the chat through the browser's session storage, NOT through the web
 * address. A message in the address could be planted in a link someone else sends you; this can only be
 * written by a page of this site, in your own browser tab.
 */
import { cleanAsk } from "../lib/dashboard";

const KEY = "tw_ask";

export function setAsk(text: string): void {
  const t = cleanAsk(text);
  if (!t) return;
  try { window.sessionStorage.setItem(KEY, t); } catch { /* storage unavailable: the chat simply opens empty */ }
}

/** Returns the waiting message once, and forgets it. */
export function takeAsk(): string | null {
  try {
    const v = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    return cleanAsk(v);
  } catch { return null; }
}
