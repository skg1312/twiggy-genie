/**
 * The messages the chat route streams to the browser, and how the browser (and the server, when it
 * saves a conversation) turns them into what is on screen. Pure: no React, no network, no database.
 *
 * The wire format is NDJSON: one JSON object per line, so a half-received line can simply wait.
 */

export type ChatEvent =
  | { type: "tool_start"; id: string; name: string; input: unknown }
  | { type: "tool_end"; id: string; ok: boolean; errorCode: string | null; ms: number }
  | { type: "text"; delta: string }
  | { type: "done"; modelUsed: string }
  | { type: "error"; message: string };

export interface ToolStep {
  id: string;
  name: string;
  input: unknown;
  status: "running" | "ok" | "error";
  errorCode: string | null;
  ms: number | null;
}

/** One exchange: what the user said, what Genie did, and what Genie answered. */
export interface UiTurn {
  id: string;
  user: string;
  tools: ToolStep[];
  text: string;
  status: "working" | "done" | "error";
  error: string | null;
}

export function newTurn(id: string, user: string): UiTurn {
  return { id, user, tools: [], text: "", status: "working", error: null };
}

/** Applies one event to a turn and returns the new turn. Never mutates, never throws. */
export function applyEvent(turn: UiTurn, e: ChatEvent): UiTurn {
  switch (e.type) {
    case "tool_start": {
      if (turn.tools.some((t) => t.id === e.id)) return turn;
      return { ...turn, tools: [...turn.tools, { id: e.id, name: e.name, input: e.input, status: "running", errorCode: null, ms: null }] };
    }
    case "tool_end":
      return { ...turn, tools: turn.tools.map((t) => (t.id === e.id ? { ...t, status: e.ok ? "ok" : "error", errorCode: e.errorCode, ms: e.ms } : t)) };
    case "text":
      return { ...turn, text: turn.text + e.delta };
    case "done":
      // a step still marked running when the turn ends can no longer be running
      return { ...turn, status: "done", tools: turn.tools.map((t) => (t.status === "running" ? { ...t, status: "error", errorCode: "INTERRUPTED" } : t)) };
    case "error":
      return { ...turn, status: "error", error: e.message, tools: turn.tools.map((t) => (t.status === "running" ? { ...t, status: "error", errorCode: "INTERRUPTED" } : t)) };
    default:
      return turn;
  }
}

export function encodeEvent(e: ChatEvent): string {
  return JSON.stringify(e) + "\n";
}

export function isChatEvent(x: unknown): x is ChatEvent {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  switch (o.type) {
    case "tool_start": return typeof o.id === "string" && typeof o.name === "string";
    case "tool_end": return typeof o.id === "string" && typeof o.ok === "boolean" && typeof o.ms === "number" && (o.errorCode === null || typeof o.errorCode === "string");
    case "text": return typeof o.delta === "string";
    case "done": return typeof o.modelUsed === "string";
    case "error": return typeof o.message === "string";
    default: return false;
  }
}

/**
 * Reads a stream that arrives in arbitrary pieces. Feed it each piece of text; it returns the
 * complete events found so far and keeps any unfinished line for the next piece. Bad lines are skipped.
 */
export function createEventDecoder(): (piece: string) => ChatEvent[] {
  let buffer = "";
  return (piece: string) => {
    buffer += piece;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    const events: ChatEvent[] = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (isChatEvent(parsed)) events.push(parsed);
      } catch { /* a corrupt line is skipped, not fatal */ }
    }
    return events;
  };
}

/** Splits a reply into small pieces for streaming, without cutting words in half. */
export function chunkText(text: string, size = 28): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const word of text.split(/(\s+)/)) {
    if (current.length + word.length > size && current.length > 0) { pieces.push(current); current = ""; }
    current += word;
  }
  if (current) pieces.push(current);
  return pieces;
}
