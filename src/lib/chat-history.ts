/**
 * Keeps a stored conversation from growing without limit, WITHOUT cutting a tool call away from
 * its result (which would make the history invalid for the model).
 */
import type { ModelMessage } from "ai";

/** Keeps the last `maxUserTurns` user messages and everything after the first of them. */
export function trimHistory(messages: ModelMessage[], maxUserTurns = 10): ModelMessage[] {
  const userIdx: number[] = [];
  messages.forEach((m, i) => { if (m.role === "user") userIdx.push(i); });
  if (userIdx.length <= maxUserTurns) return messages;
  return messages.slice(userIdx[userIdx.length - maxUserTurns]!);
}
