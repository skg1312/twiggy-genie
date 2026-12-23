/** Storage for the chat: one conversation per user, one reply at a time. */
import type { ModelMessage } from "ai";
import { query } from "./db";
import { trimHistory } from "./chat-history";
import type { UiTurn } from "./chat-events";

export interface Conversation { id: string; modelMessages: ModelMessage[]; uiTurns: UiTurn[] }

const MAX_UI_TURNS = 40;
const BUSY_SECONDS = 90;

const asArray = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

export async function loadConversation(userId: string): Promise<Conversation> {
  const rows = await query<{ id: string; model_messages: unknown; ui_turns: unknown }>(
    `INSERT INTO conversations (user_id) VALUES ($1)
     ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
     RETURNING id, model_messages, ui_turns`, [userId]);
  const r = rows[0]!;
  return { id: r.id, modelMessages: asArray<ModelMessage>(r.model_messages), uiTurns: asArray<UiTurn>(r.ui_turns) };
}

/** Claims the right to write a reply. False when another reply for this user is still being written. */
export async function tryAcquireTurn(userId: string): Promise<boolean> {
  const rows = await query(
    `UPDATE conversations SET busy_until = now() + make_interval(secs => $2)
      WHERE user_id = $1 AND (busy_until IS NULL OR busy_until < now()) RETURNING id`,
    [userId, BUSY_SECONDS]);
  return rows.length > 0;
}

export async function releaseTurn(userId: string): Promise<void> {
  await query("UPDATE conversations SET busy_until = NULL WHERE user_id = $1", [userId]);
}

/** Adds one finished exchange to the stored conversation. Call only while holding the turn. */
export async function saveTurn(userId: string, current: Conversation, addedModelMessages: ModelMessage[], uiTurn: UiTurn): Promise<void> {
  const model = trimHistory([...current.modelMessages, ...addedModelMessages]);
  const ui = [...current.uiTurns, uiTurn].slice(-MAX_UI_TURNS);
  await query(
    "UPDATE conversations SET model_messages = $2::jsonb, ui_turns = $3::jsonb, updated_at = now() WHERE user_id = $1",
    [userId, JSON.stringify(model), JSON.stringify(ui)]);
}

/** "New chat": forgets the conversation. The cart and any placed orders are not touched. */
export async function resetConversation(userId: string): Promise<void> {
  await query(
    "UPDATE conversations SET model_messages = '[]'::jsonb, ui_turns = '[]'::jsonb, busy_until = NULL, updated_at = now() WHERE user_id = $1",
    [userId]);
}

/** Reads a conversation WITHOUT creating one (the admin view must not change anything). */
export async function peekConversation(userId: string): Promise<{ uiTurns: UiTurn[]; updatedAt: string | null }> {
  const rows = await query<{ ui_turns: unknown; updated_at: Date }>("SELECT ui_turns, updated_at FROM conversations WHERE user_id = $1", [userId]);
  const r = rows[0];
  return { uiTurns: r ? asArray<UiTurn>(r.ui_turns) : [], updatedAt: r ? new Date(r.updated_at).toISOString() : null };
}
