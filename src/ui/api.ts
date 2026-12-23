/** Small helpers the pages use to talk to this app's own API. Browser side. */
import type { CartView } from "../lib/cart";
import type { OrderTracking } from "../lib/orders";
import type { User } from "../lib/users";
import { friendlyFormErrors } from "../lib/profile-form";

export type { CartView, OrderTracking, User };

export interface ApiFailure { status: number; code: string; message: string; details: string[] }
export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiFailure };

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const text = await res.text();
    let data: Record<string, unknown> | null = null;
    try { data = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON */ }
    if (res.ok) return { ok: true, data: data as T };
    return {
      ok: false,
      error: {
        status: res.status,
        code: typeof data?.error === "string" ? data.error : "error",
        message: typeof data?.message === "string" ? data.message : "Something went wrong. Please try again.",
        details: Array.isArray(data?.details) ? (data.details as unknown[]).filter((d): d is string => typeof d === "string") : [],
      },
    };
  } catch {
    return { ok: false, error: { status: 0, code: "network", message: "Could not reach the server. Check your connection and try again.", details: [] } };
  }
}

/** The sentences to show for a failed request. */
export function failureMessages(f: ApiFailure): string[] {
  const source = f.details.length > 0 ? f.details : [f.message];
  const friendly = friendlyFormErrors(source);
  return friendly.length > 0 ? friendly : [f.message];
}
