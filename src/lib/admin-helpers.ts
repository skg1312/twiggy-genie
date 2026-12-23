/**
 * Small pure helpers for the admin console: paging, safe search patterns, id checks, and the list of
 * actions an admin may perform. No database here, so every rule is unit-tested.
 */

export const PAGE_SIZE = 25;
/** The order list looks at the newest orders only: status is computed, so filtering happens in memory. */
export const ORDER_WINDOW = 300;

export const isUuid = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** A page number from the address bar: whole, at least 1, never absurd. Anything else is page 1. */
export function parsePage(v: string | null | undefined): number {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 10_000) : 1;
}

/**
 * Turns what an admin typed into a safe ILIKE pattern: the characters that mean something to LIKE
 * (% _ \) are escaped so they are searched for, not interpreted. Empty input means "no search".
 */
export function likePattern(q: string | null | undefined): string | null {
  const t = (q ?? "").trim().slice(0, 80);
  return t ? `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
}

export const USER_ACTIONS = ["sign_out_everywhere", "clear_chat"] as const;
export const ORDER_ACTIONS = ["cancel"] as const;

/** Reads {id|order_id, action} from a request body. Only a listed action and a real UUID get through. */
export function parseAction<T extends string>(body: unknown, allowed: readonly T[], idField: string): { action: T; id: string } | null {
  const o = body as Record<string, unknown> | null;
  if (!o || typeof o !== "object") return null;
  const action = o.action, id = o[idField];
  if (typeof action !== "string" || !(allowed as readonly string[]).includes(action) || !isUuid(id)) return null;
  return { action: action as T, id };
}

export const ORDER_FILTERS = ["all", "active", "delivered", "cancelled"] as const;
export type OrderFilter = (typeof ORDER_FILTERS)[number];

export const parseOrderFilter = (v: string | null | undefined): OrderFilter =>
  (ORDER_FILTERS as readonly string[]).includes(v ?? "") ? (v as OrderFilter) : "all";

export function matchesFilter(status: string, filter: OrderFilter): boolean {
  switch (filter) {
    case "all": return true;
    case "cancelled": return status === "CANCELLED";
    case "delivered": return status === "DELIVERED";
    case "active": return status !== "CANCELLED" && status !== "DELIVERED";
  }
}

export function paginate<T>(items: T[], page: number): { rows: T[]; total: number; pages: number; page: number } {
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const p = Math.min(page, pages);
  return { rows: items.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE), total: items.length, pages, page: p };
}
