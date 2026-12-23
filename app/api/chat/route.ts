/**
 * The chat. The conversation lives on the server.
 *
 *   GET    /api/chat   the saved conversation, for drawing the page
 *   POST   /api/chat   {message}  runs Genie and STREAMS what it does as it goes (one JSON object per line):
 *                      each tool as it starts and ends, then the reply, then "done"
 *   DELETE /api/chat   starts a new chat (the cart and orders are untouched)
 *
 * Genie talks to this app's own /mcp endpoint with a short-lived token made for this one reply, exactly
 * like an outside assistant would. The token is revoked when the reply is finished.
 */
import { getSessionUser, json, readJsonBody, rejectCrossSite } from "../../../src/lib/auth";
import { recordAttempt, tooManyAttempts } from "../../../src/lib/auth-throttle";
import { appOrigin, friendlyChatError } from "../../../src/lib/chat-errors";
import { applyEvent, chunkText, encodeEvent, newTurn, type ChatEvent } from "../../../src/lib/chat-events";
import { loadConversation, releaseTurn, resetConversation, saveTurn, tryAcquireTurn } from "../../../src/lib/conversations";
import { runGenieTurn } from "../../../src/lib/genie";
import { issueToken, revokeToken } from "../../../src/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_MESSAGE_CHARS = 1000;
const CHAT_LIMIT = 40;               // replies per user per window
const CHAT_WINDOW_SECONDS = 10 * 60;
const MCP_TOKEN_TTL_MS = 5 * 60 * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function GET(req: Request): Promise<Response> {
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  const conv = await loadConversation(user.id);
  return json({ turns: conv.uiTurns });
}

export async function DELETE(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  await loadConversation(user.id);
  await resetConversation(user.id);
  return json({ ok: true });
}

export async function POST(req: Request): Promise<Response> {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const user = await getSessionUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);

  const body = await readJsonBody(req);
  if (!body.ok) return body.response;
  const raw = (body.data as { message?: unknown } | null)?.message;
  const message = typeof raw === "string" ? raw.trim() : "";
  if (message.length === 0) return json({ error: "empty_message", message: "Type a message first." }, 400);
  if (message.length > MAX_MESSAGE_CHARS) return json({ error: "message_too_long", message: `Please keep messages under ${MAX_MESSAGE_CHARS} characters.` }, 400);

  const limitKey = `chat:user:${user.id}`;
  if (await tooManyAttempts(limitKey, CHAT_LIMIT, CHAT_WINDOW_SECONDS)) {
    return json({ error: "too_many_messages", message: "That is a lot of messages in a short time. Please wait a few minutes." }, 429);
  }

  const conv = await loadConversation(user.id);
  if (!(await tryAcquireTurn(user.id))) {
    return json({ error: "busy", message: "Genie is still answering your last message." }, 409);
  }
  await recordAttempt(limitKey);

  const origin = appOrigin(req.url, process.env.APP_URL);
  const encoder = new TextEncoder();
  let clientGone = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let turn = newTurn(crypto.randomUUID(), message);
      // Everything goes through here, so the saved turn is exactly what was streamed.
      const emit = (e: ChatEvent) => {
        turn = applyEvent(turn, e);
        if (clientGone) return;
        try { controller.enqueue(encoder.encode(encodeEvent(e))); } catch { clientGone = true; }
      };

      let mcpToken: string | null = null;
      try {
        mcpToken = await issueToken(user.id, "mcp", "genie-chat", MCP_TOKEN_TTL_MS);
        const userMessage = { role: "user" as const, content: message };
        const result = await runGenieTurn({
          user, messages: [...conv.modelMessages, userMessage], mcpUrl: `${origin}/mcp`, mcpToken, onEvent: emit,
        });

        // The reply was checked before it is shown. It is delivered in small pieces so the page fills in live.
        for (const piece of chunkText(result.text)) { emit({ type: "text", delta: piece }); await sleep(10); }
        emit({ type: "done", modelUsed: result.modelUsed });
        await saveTurn(user.id, conv, [userMessage, ...result.newMessages], turn);
      } catch (e) {
        console.error("chat turn failed:", e instanceof Error ? e.message : e);
        emit({ type: "error", message: friendlyChatError(e) });
        try { await saveTurn(user.id, conv, [], turn); } catch { /* the screen already has the error */ }
      } finally {
        if (mcpToken) await revokeToken(mcpToken).catch(() => {});
        await releaseTurn(user.id).catch(() => {});
        try { controller.close(); } catch { /* already closed by a disconnect */ }
      }
    },
    cancel() { clientGone = true; },   // the person left: the reply still finishes and is saved
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" },
  });
}
