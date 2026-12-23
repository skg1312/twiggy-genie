/**
 * Wording and number formatting for the screens. Pure, so it is tested.
 * Names follow the guidance for interface copy: plain verbs, what the person would say.
 */

export const rupees = (n: number): string => `\u20B9${new Intl.NumberFormat("en-IN").format(Math.round(n))}`;

export const minutes = (n: number | null | undefined): string => (n === null || n === undefined ? "" : n <= 1 ? "1 min" : `${Math.round(n)} min`);

const TOOL_WORDS: Record<string, { running: string; done: string }> = {
  search_restaurants: { running: "Searching restaurants", done: "Searched restaurants" },
  get_menu: { running: "Opening the menu", done: "Opened the menu" },
  add_to_cart: { running: "Adding to your cart", done: "Added to your cart" },
  update_cart_item: { running: "Changing your cart", done: "Changed your cart" },
  clear_cart: { running: "Emptying your cart", done: "Emptied your cart" },
  view_cart: { running: "Checking your cart", done: "Checked your cart" },
  preview_order: { running: "Preparing your order summary", done: "Prepared your order summary" },
  place_order: { running: "Placing your order", done: "Placed your order" },
  track_order: { running: "Checking your order", done: "Checked your order" },
  cancel_order: { running: "Cancelling your order", done: "Cancelled your order" },
  get_profile: { running: "Reading your profile", done: "Read your profile" },
};

export function toolLabel(name: string, status: "running" | "ok" | "error", errorCode: string | null = null): string {
  if (status === "error") return errorLabel(errorCode);
  const words = TOOL_WORDS[name];
  if (!words) return status === "running" ? "Working" : "Done";
  return status === "running" ? words.running : words.done;
}

export function errorLabel(code: string | null): string {
  switch (code) {
    case "USER_CONFIRMATION_REQUIRED": return "Waiting for your confirmation";
    case "HIGH_VALUE_RECONFIRMATION_REQUIRED": return "Large order: asking you to confirm the total again";
    case "DISH_NOT_SAFE": return "Not added: not safe for your diet or allergies";
    case "RESTAURANT_CLOSED": return "That restaurant is closed";
    case "CONFIRMATION_INVALID": return "The order summary was out of date";
    case "INTERRUPTED": return "Stopped";
    default: return "Could not do that";
  }
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** A short, readable summary of what a tool was asked to do, or "" when there is nothing to add. */
export function toolDetail(name: string, input: unknown): string {
  const i = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const parts: string[] = [];
  if (name === "search_restaurants") {
    const q = str(i.query); if (q) parts.push(q);
    const r = str(i.restaurant); if (r) parts.push(`restaurant: ${r}`);
    const c = str(i.cuisine); if (c) parts.push(c);
    if (i.veg_only === true) parts.push("vegetarian only");
    const lo = num(i.min_spice), hi = num(i.max_spice);
    if (lo !== null && hi !== null) parts.push(`spice ${lo} to ${hi}`);
    else if (lo !== null) parts.push(`spice ${lo} or more`);
    else if (hi !== null) parts.push(`spice ${hi} or less`);
    const p = num(i.max_price); if (p !== null) parts.push(`under ${rupees(p)}`);
    const e = num(i.max_eta_minutes); if (e !== null) parts.push(`within ${e} min`);
    const rt = num(i.min_rating); if (rt !== null) parts.push(`rated ${rt}+`);
  } else if (name === "add_to_cart" || name === "update_cart_item") {
    const q = num(i.quantity); if (q !== null) parts.push(q === 0 ? "remove" : `quantity ${q}`);
  } else if (name === "preview_order") {
    const t = num(i.max_total); if (t !== null) parts.push(`limit ${rupees(t)}`);
  } else if (name === "place_order") {
    if (i.acknowledge_high_value === true) parts.push("total confirmed twice");
  }
  return parts.join(", ").slice(0, 120);
}

export const STATUS_LABEL: Record<string, string> = {
  PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered", CANCELLED: "Cancelled",
};

export const STAGE_ORDER = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;

/** How far along an order is, as an index into STAGE_ORDER (-1 when cancelled or unknown). */
export function stageIndex(status: string): number {
  return STAGE_ORDER.indexOf(status as (typeof STAGE_ORDER)[number]);
}

export const isFinished = (status: string): boolean => status === "DELIVERED" || status === "CANCELLED";

/** Time left until an estimated delivery clock time, in whole minutes (never negative). */
export function minutesUntil(iso: string, now: number = Date.now()): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : Math.max(0, Math.ceil((t - now) / 60000));
}

/** "23 Dec 2026, 8:14 pm" in India time. The time zone is fixed so the server and the browser print the same text. */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "unknown" : d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
}
