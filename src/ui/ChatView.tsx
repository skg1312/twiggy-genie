"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type CartView, type OrderTracking, type User } from "./api";
import { OrderSlip } from "./OrderSlip";
import { ToolSteps } from "./ToolSteps";
import { applyEvent, createEventDecoder, newTurn, type UiTurn } from "../lib/chat-events";
import { isFinished, rupees } from "../lib/format";
import { takeAsk } from "./handoff";

const SUGGESTIONS = [
  "Something spicy under \u20B9300 that arrives in 30 minutes",
  "A dessert under \u20B9150",
  "Two masala dosas",
  "A light lunch",
];

const DIET_WORDS: Record<string, string> = { veg: "vegetarian", jain: "Jain", eggetarian: "eggetarian", nonveg: "non-vegetarian" };

/** One sentence telling the person what Genie already knows, so they can see it is using their profile. */
function knows(user: User): string {
  const diet = DIET_WORDS[user.diet] ?? user.diet;
  const avoid = user.allergens.length > 0 ? `, avoid ${user.allergens.map((a) => a.replace("_", " ")).join(" and ")}` : "";
  return `You are ${diet}${avoid}, and order in ${user.city}.`;
}

export function ChatView() {
  const [user, setUser] = useState<User | null>(null);
  const [turns, setTurns] = useState<UiTurn[]>([]);
  const [cart, setCart] = useState<CartView | null>(null);
  const [orders, setOrders] = useState<OrderTracking[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [slipOpen, setSlipOpen] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  const refreshSide = useCallback(async () => {
    const [c, o] = await Promise.all([api<{ cart: CartView }>("/api/cart"), api<{ orders: OrderTracking[] }>("/api/orders")]);
    if (c.ok) setCart(c.data.cart);
    if (o.ok) setOrders(o.data.orders);
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      const me = await api<{ user: User }>("/api/me");
      if (!alive) return;
      if (!me.ok) { window.location.replace("/login"); return; }
      setUser(me.data.user);
      const history = await api<{ turns: UiTurn[] }>("/api/chat");
      if (alive && history.ok) setTurns(history.data.turns);
      await refreshSide();
      if (alive) setReady(true);
    })();
    return () => { alive = false; };
  }, [refreshSide]);

  // While an order is on its way, keep its progress fresh.
  const hasActiveOrder = orders.some((o) => !isFinished(o.status));
  useEffect(() => {
    if (!hasActiveOrder) return;
    const timer = setInterval(() => { void refreshSide(); }, 4000);
    return () => clearInterval(timer);
  }, [hasActiveOrder, refreshSide]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [turns]);

  const send = useCallback(async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setBusy(true);
    setInput("");
    const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setTurns((prev) => [...prev, newTurn(id, message)]);
    const patch = (fn: (t: UiTurn) => UiTurn) => setTurns((prev) => prev.map((t) => (t.id === id ? fn(t) : t)));

    try {
      const res = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }) });
      if (!res.ok || !res.body) {
        let reason = "Something went wrong. Please try again.";
        try { const j = (await res.json()) as { message?: string }; if (j.message) reason = j.message; } catch { /* keep the default */ }
        patch((t) => applyEvent(t, { type: "error", message: reason }));
        return;
      }
      const reader = res.body.getReader();
      const utf8 = new TextDecoder();
      const decode = createEventDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const event of decode(utf8.decode(value, { stream: true }))) patch((t) => applyEvent(t, event));
      }
      patch((t) => (t.status === "working"
        ? applyEvent(t, { type: "error", message: "The connection dropped before Genie finished. Reload the page to see the final answer." })
        : t));
    } catch {
      patch((t) => applyEvent(t, { type: "error", message: "Could not reach the server. Check your connection and try again." }));
    } finally {
      setBusy(false);
      void refreshSide();
    }
  }, [busy, refreshSide]);

  // A message started from the dashboard ("Order again", an idea chip) is sent once the chat is ready.
  const handoffDone = useRef(false);
  useEffect(() => {
    if (!ready || handoffDone.current) return;
    handoffDone.current = true;
    const ask = takeAsk();
    if (ask) void send(ask);
  }, [ready, send]);

  async function newChat() {
    if (busy) return;
    const r = await api("/api/chat", { method: "DELETE" });
    if (r.ok) setTurns([]);
  }

  const cartCount = cart?.item_count ?? 0;

  return (
    <div className="chat">
      <section className="chat-main" aria-label="Chat with Genie">
        <div className="chat-head">
          <p>{user ? <>{knows(user)} <Link href="/profile">Change this</Link></> : "Loading your profile"}</p>
          <div className="chat-head-actions">
            <button type="button" className="btn btn-quiet slip-toggle" onClick={() => setSlipOpen(true)}>
              Your order{cartCount > 0 && cart ? ` (${rupees(cart.total)})` : ""}
            </button>
            {turns.length > 0 && <button type="button" className="btn btn-quiet" onClick={newChat} disabled={busy}>New chat</button>}
          </div>
        </div>

        <div className="messages">
          {ready && turns.length === 0 && (
            <div className="empty">
              <h2>What are you in the mood for?</h2>
              <div className="suggestions">
                {SUGGESTIONS.map((s) => <button key={s} type="button" className="suggestion" onClick={() => void send(s)} disabled={busy}>{s}</button>)}
              </div>
            </div>
          )}
          {turns.map((t) => (
            <article key={t.id} className="exchange">
              <p className="msg-user">{t.user}</p>
              <div className="msg-genie" aria-live="polite">
                <ToolSteps steps={t.tools} working={t.status === "working"} />
                {t.text && <p className="genie-text">{t.text}</p>}
                {t.status === "working" && !t.text && t.tools.length === 0 && <p className="thinking">Genie is thinking</p>}
                {t.error && <p className="problem" role="alert">{t.error}</p>}
              </div>
            </article>
          ))}
          <div ref={endRef} />
        </div>

        <div className="composer-wrap">
          <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
            <label htmlFor="message" className="sr-only">Message to Genie</label>
            <textarea
              id="message" rows={1} maxLength={1000} value={input} disabled={busy}
              placeholder="Say what you feel like"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(input); } }}
            />
            <button type="submit" className="btn btn-primary" disabled={busy || !input.trim()}>Send</button>
          </form>
          <p className="composer-note">Genie always shows you the order and waits for your yes before it places anything.</p>
        </div>
      </section>

      <OrderSlip cart={cart} orders={orders} user={user} open={slipOpen} onClose={() => setSlipOpen(false)} />
    </div>
  );
}
