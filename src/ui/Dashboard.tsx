"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, type CartView, type OrderTracking, type User } from "./api";
import { OrderCard } from "./OrderSlip";
import { setAsk } from "./handoff";
import { greeting, moodIdeas, profileSummary, reorderMessage, type DashboardStats } from "../lib/dashboard";
import type { DashboardPayload } from "../lib/dashboard-load";
import { formatWhen, isFinished, rupees, STATUS_LABEL } from "../lib/format";
import { istHour, mealTime } from "../lib/meal-time";

/** What the page shows. `mcp_url` only comes with a refresh from the API. */
type DashboardData = DashboardPayload & { mcp_url?: string };
interface NewToken { token: string; expires_at: string; mcp_url: string }

const when = formatWhen;

/** Opens the chat and, if there is something to say, sends it as soon as the chat is ready. */
function startChat(text?: string) {
  if (text) setAsk(text);
  window.location.assign("/chat");
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn btn-quiet" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1800); }); }}>
      {done ? "Copied" : label}
    </button>
  );
}

function MemoryCard({ memory, onChanged }: { memory: DashboardData["memory"]; onChanged: () => void }) {
  async function act(action: "forget" | "pause" | "resume", question?: string) {
    if (question && !window.confirm(question)) return;
    await api("/api/memory", { method: "POST", body: { action } });
    onChanged();
  }
  return (
    <section className="card" aria-label="What Genie has learned">
      <h2>What Genie has learned</h2>
      {!memory.enabled ? (
        <>
          <p className="card-note">Learning is paused. Genie is not using your past orders.</p>
          <div className="card-actions"><button type="button" className="btn btn-quiet" onClick={() => void act("resume")}>Turn learning back on</button></div>
        </>
      ) : memory.lines.length === 0 ? (
        <p className="card-note">Nothing yet. Place an order and Genie starts to notice what you like.</p>
      ) : (
        <>
          <ul className="learned">{memory.lines.map((l) => <li key={l}>{l}</li>)}</ul>
          <p className="card-note">Worked out from your own orders. Genie uses it only as a gentle default, never instead of what you ask or what you must avoid.</p>
          <div className="card-actions">
            <button type="button" className="btn btn-quiet" onClick={() => void act("forget", "Forget what Genie has learned so far? Your orders stay. Genie just starts fresh from now.")}>Forget this</button>
            <button type="button" className="btn btn-quiet" onClick={() => void act("pause")}>Pause learning</button>
          </div>
        </>
      )}
    </section>
  );
}

function AssistantCard({ data, onChanged }: { data: DashboardData; onChanged: () => void }) {
  const [made, setMade] = useState<NewToken | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create() {
    setBusy(true); setMessage(null);
    const r = await api<NewToken>("/api/mcp-token", { method: "POST" });
    setBusy(false);
    if (r.ok) { setMade(r.data); onChanged(); } else setMessage(r.error.message);
  }
  async function removeAll() {
    if (!window.confirm("End every connection you have made? Assistants using them will stop working.")) return;
    const r = await api<{ revoked: number }>("/api/mcp-token", { method: "DELETE" });
    setMade(null);
    setMessage(r.ok ? `Ended ${r.data.revoked} connection(s).` : r.error.message);
    onChanged();
  }

  return (
    <section className="card" aria-label="Connect an assistant">
      <h2>Use your own AI assistant</h2>
      <p className="card-note">Any assistant that speaks MCP can search, fill your cart and order for you, under the same safety rules as this chat.</p>
      {made ? (
        <>
          <p className="privacy-note">Copy this now. For your safety it is shown only once. It works for 30 days.</p>
          <p className="field-label">Server address</p>
          <pre className="token-box"><code>{made.mcp_url}</code></pre>
          <p className="field-label">Connection token</p>
          <pre className="token-box"><code>{made.token}</code></pre>
          <p className="card-note">Send it as a header: <code>Authorization: Bearer your-token</code>.</p>
          <div className="card-actions">
            <CopyButton text={made.mcp_url} label="Copy address" />
            <CopyButton text={made.token} label="Copy token" />
            <CopyButton text={`npx mcp-remote ${made.mcp_url} --header "Authorization: Bearer ${made.token}"`} label="Copy command for apps without headers" />
          </div>
        </>
      ) : (
        <p className="card-note">{data.live_tokens === 0 ? "You have no connections yet." : `You have ${data.live_tokens} active ${data.live_tokens === 1 ? "connection" : "connections"}.`}</p>
      )}
      {message && <p className="saved" role="status">{message}</p>}
      <div className="card-actions">
        <button type="button" className="btn btn-primary" onClick={() => void create()} disabled={busy}>{made ? "Make another" : "Connect an assistant"}</button>
        {data.live_tokens > 0 && <button type="button" className="btn btn-quiet" onClick={() => void removeAll()}>End all connections</button>}
      </div>
    </section>
  );
}

/** `initial` comes from the server, so a signed-in person sees their dashboard in the very first response: no "Loading", no landing page. */
export function Dashboard({ initial }: { initial?: DashboardPayload }) {
  const [data, setData] = useState<DashboardData | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState("");

  const load = useCallback(async () => {
    const r = await api<DashboardData>("/api/dashboard");
    if (r.ok) setData(r.data);
    else if (r.error.status === 401) window.location.replace("/login");
    else setFailed(true);
  }, []);
  useEffect(() => { if (!initial) void load(); }, [load, initial]);          // with server data there is nothing to wait for

  const hasActive = data?.orders.some((o) => !isFinished(o.status)) ?? false;
  useEffect(() => {
    if (!hasActive) return;
    const timer = setInterval(() => { void load(); }, 5000);          // progress stays fresh while an order is on its way
    return () => clearInterval(timer);
  }, [hasActive, load]);

  if (failed) return <main className="dash"><p className="card-note">The dashboard could not load. Please refresh the page.</p></main>;
  if (!data) return <main className="dash"><p className="card-note">Loading</p></main>;

  const now = new Date();
  const meal = mealTime(now).meal;
  const you = profileSummary(data.user);
  const active = data.orders.filter((o) => !isFinished(o.status));
  const past = data.orders.filter((o) => isFinished(o.status));
  const { stats, cart } = data;

  return (
    <main className="dash">
      <div className="dash-head">
        <h1>{greeting(istHour(now), data.user.name)}</h1>
        <p className="dash-sub">It is {meal} in {data.user.city}. What are you in the mood for?</p>
      </div>

      <div className="dash-grid">
        <div className="dash-col">
          <section className="card" aria-label="Start an order">
            <h2>Ask Genie</h2>
            <form className="mood" onSubmit={(e) => { e.preventDefault(); startChat(text); }}>
              <label className="sr-only" htmlFor="mood">What would you like to eat?</label>
              <input id="mood" type="text" value={text} maxLength={500} placeholder={"For example: a light lunch under \u20B9300"} onChange={(e) => setText(e.target.value)} />
              <button type="submit" className="btn btn-primary">Ask</button>
            </form>
            <div className="chips">
              {moodIdeas(meal).map((idea) => <button key={idea} type="button" className="suggestion" onClick={() => startChat(idea)}>{idea}</button>)}
            </div>
          </section>

          {cart.items.length > 0 && (
            <section className="card card-cart" aria-label="Your cart">
              <h2>Your cart</h2>
              <p>{cart.items.map((i) => `${i.quantity} \u00D7 ${i.name}`).join(", ")}. {rupees(cart.total)}.</p>
              <div className="card-actions"><button type="button" className="btn btn-primary" onClick={() => startChat()}>Continue in chat</button></div>
            </section>
          )}

          {active.length > 0 && (
            <section className="card" aria-label="Orders on their way">
              <h2>On its way</h2>
              <div className="orders-list">{active.map((o) => <OrderCard key={o.order_id} order={o} />)}</div>
            </section>
          )}

          <section className="card" aria-label="Recent orders">
            <h2>Recent orders</h2>
            {past.length === 0 ? <p className="card-note">{active.length > 0 ? "Finished orders will appear here." : "Nothing yet. Your first order will show up here."}</p> : (
              <ul className="recent-list">
                {past.map((o) => (
                  <li key={o.order_id}>
                    <div>
                      <strong>{o.restaurant.name}</strong>
                      <p className="card-note">{o.items.map((i) => `${i.quantity} \u00D7 ${i.name}`).join(", ")}. {rupees(o.total)}. {STATUS_LABEL[o.status] ?? o.status}, {when(o.placed_at)}</p>
                    </div>
                    <button type="button" className="btn btn-quiet" onClick={() => startChat(reorderMessage(o))}>Order again</button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside className="dash-col" aria-label="About you">
          <section className="card" aria-label="What Genie knows">
            <h2>What Genie knows about you</h2>
            <dl className="kv">
              <dt>Diet</dt><dd>{you.diet}</dd>
              <dt>Avoids</dt><dd>{you.avoids}</dd>
              <dt>City</dt><dd>{you.city}</dd>
              <dt>Usual budget</dt><dd>{you.budget}</dd>
            </dl>
            <p className="card-note">Genie applies this to every search and every order, automatically.</p>
            <div className="card-actions"><Link href="/profile" className="btn btn-quiet">Change this</Link></div>
          </section>

          <section className="card" aria-label="Your numbers">
            <h2>Your numbers</h2>
            {stats.orders === 0 ? <p className="card-note">Place an order and your numbers will show here.</p> : (
              <dl className="numbers">
                <div><dt>Orders</dt><dd>{stats.orders}</dd></div>
                <div><dt>Spent</dt><dd>{rupees(stats.spent)}</dd></div>
                {stats.favouriteRestaurant && <div className="wide"><dt>Favourite place</dt><dd>{stats.favouriteRestaurant}</dd></div>}
                {stats.favouriteDish && <div className="wide"><dt>Most ordered</dt><dd>{stats.favouriteDish}</dd></div>}
                {stats.cancelled > 0 && <div><dt>Cancelled</dt><dd>{stats.cancelled}</dd></div>}
              </dl>
            )}
          </section>

          <MemoryCard memory={data.memory} onChanged={() => void load()} />
          <AssistantCard data={data} onChanged={() => void load()} />
        </aside>
      </div>
    </main>
  );
}
