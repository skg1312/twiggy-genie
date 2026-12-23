/**
 * Token counts from an AI SDK result, read defensively: the field names differ between SDK versions,
 * and a missing count must show as "unknown", never as zero.
 */
export interface Usage { inputTokens: number | null; outputTokens: number | null }

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function extractUsage(result: unknown): Usage {
  const r = result as { totalUsage?: Record<string, unknown>; usage?: Record<string, unknown> } | null;
  const u = r?.totalUsage ?? r?.usage ?? {};
  return {
    inputTokens: num(u.inputTokens) ?? num(u.promptTokens),
    outputTokens: num(u.outputTokens) ?? num(u.completionTokens),
  };
}

/** Adds two usages; unknown plus a number is the number, unknown plus unknown stays unknown. */
export function addUsage(a: Usage, b: Usage): Usage {
  const add = (x: number | null, y: number | null) => (x === null && y === null ? null : (x ?? 0) + (y ?? 0));
  return { inputTokens: add(a.inputTokens, b.inputTokens), outputTokens: add(a.outputTokens, b.outputTokens) };
}
