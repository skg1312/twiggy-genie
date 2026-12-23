"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type CartView, type OrderTracking, type User } from "./api";
import type { UiTurn } from "../lib/chat-events";
import { rupees, STATUS_LABEL, toolLabel } from "../lib/format";

interface AuditRow { id: string; admin_email: string | null; action: string; target_type: string | null; target_id: string | null; created_at: string }
interface Overview { counts: Record<string, number>; audit: AuditRow[] }
interface UserRow { id: string; email: string | null; name: string | null; diet: string; allergens: string[]; city: string; is_eval: boolean; is_admin: boolean; created_at: string; orders: number; chat_turns: number | null; last_chat: string | null }
interface UserList { users: UserRow[]; total: number; pages: number; page: number }
interface OrderRow { id: string; user_id: string; user_email: string | null; restaurant: string; items: string; total: number; status: string; can_cancel: boolean; placed_at: string }
interface OrderList { items: OrderRow[]; total: number; pages: number; page: number; window: number }
interface Detail { user: User & { is_admin: boolean; created_at?: string }; orders: OrderTracking[]; cart: CartView; chat: { uiTurns: UiTurn[]; updatedAt: string | null } }

const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "never");

const ACTION_WORDS: Record<string, string> = {
  view_user: "Opened a person's page", sign_out_everywhere: "Signed a person out everywhere", clear_chat: "Cleared a chat", cancel_order: "Cancelled an order",
};

const STATS: [string, string][] = [
  ["web_users", "People signed up"], ["test_users", "Test accounts"], ["new_web_users_24h", "New people, last 24 hours"],
  ["orders_total", "Orders placed"], ["orders_24h", "Orders, last 24 hours"], ["orders_cancelled", "Orders cancelled"],
  ["conversations", "Chats with messages"], ["conversations_active_24h", "Chats active, last 24 hours"],
  ["live_tokens", "Sessions and tokens in use"], ["login_failures_1h", "Failed sign-ins, last hour"],
];

function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  if (pages <= 1) return null;
  return (
    <div className="pager">
      <button type="button" className="btn btn-quiet" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button type="button" className="btn btn-quiet" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
}

function OverviewTab() {
  const [data, setData] = useState<Overview | null>(null);
  useEffect(() => { void api<Overview>("/api/admin/overview").then((r) => { if (r.ok) setData(r.data); }); }, []);
  if (!data) return <p className="admin-note">Loading</p>;
  return (
    <>
      <dl className="stat-grid">
        {STATS.map(([key, label]) => <div key={key} className="stat"><dt>{label}</dt><dd>{data.counts[key] ?? 0}</dd></div>)}
        <div className="stat"><dt>Value of orders, not cancelled</dt><dd>{rupees(data.counts.order_value_rupees ?? 0)}</dd></div>
      </dl>
      <h2 className="admin-h">What admins did lately</h2>
      {data.audit.length === 0 ? <p className="admin-note">Nothing yet.</p> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
          <tbody>{data.audit.map((a) => (
            <tr key={a.id}><td>{when(a.created_at)}</td><td>{a.admin_email ?? "an admin who was deleted"}</td><td>{ACTION_WORDS[a.action] ?? a.action}{a.target_id ? ` (${a.target_id.slice(0, 8)})` : ""}</td></tr>
          ))}</tbody>
        </table></div>
      )}
    </>
  );
}

function DetailPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const load = useCallback(async () => { const r = await api<Detail>(`/api/admin/user?id=${encodeURIComponent(id)}`); if (r.ok) setD(r.data); else setMessage(r.error.message); }, [id]);
  useEffect(() => { void load(); }, [load]);

  async function act(action: "sign_out_everywhere" | "clear_chat", question: string) {
    if (!window.confirm(question)) return;
    const r = await api<{ message: string }>("/api/admin/user", { method: "POST", body: { id, action } });
    setMessage(r.ok ? r.data.message : r.error.message);
    void load();
  }

  if (!d) return <section className="detail"><p className="admin-note">{message ?? "Loading"}</p></section>;
  return (
    <section className="detail" aria-label="One person">
      <div className="detail-head">
        <div>
          <h2>{d.user.name ?? d.user.email ?? "Test account"}</h2>
          <p className="admin-note">{d.user.email ?? "No email (test account)"}. Joined {when(d.user.created_at)}. {d.user.diet}, {d.user.allergens.length ? `avoids ${d.user.allergens.join(", ")}` : "no allergies"}, {d.user.city}.</p>
        </div>
        <button type="button" className="btn btn-quiet" onClick={onClose}>Close</button>
      </div>
      <p className="privacy-note">Chats are private. Opening this page is recorded in the audit log.</p>
      {message && <p className="saved" role="status">{message}</p>}
      <div className="detail-actions">
        <button type="button" className="btn" onClick={() => void act("sign_out_everywhere", "End every session this person has? They will have to sign in again.")}>Sign out everywhere</button>
        <button type="button" className="btn" onClick={() => void act("clear_chat", "Delete this person's chat history? Their cart and orders are not touched.")}>Clear chat</button>
      </div>

      <h3 className="admin-h">Orders</h3>
      {d.orders.length === 0 ? <p className="admin-note">No orders.</p> : (
        <div className="table-wrap"><table className="table"><thead><tr><th>Placed</th><th>Restaurant</th><th>Items</th><th>Total</th><th>Status</th></tr></thead>
          <tbody>{d.orders.map((o) => <tr key={o.order_id}><td>{when(o.placed_at)}</td><td>{o.restaurant.name}</td><td>{o.items.map((i) => `${i.quantity} \u00D7 ${i.name}`).join(", ")}</td><td>{rupees(o.total)}</td><td>{STATUS_LABEL[o.status] ?? o.status}</td></tr>)}</tbody></table></div>
      )}

      <h3 className="admin-h">Cart</h3>
      <p className="admin-note">{d.cart.items.length === 0 ? "Empty." : `${d.cart.items.map((i) => `${i.quantity} \u00D7 ${i.name}`).join(", ")}. Total ${rupees(d.cart.total)}.`}</p>

      <h3 className="admin-h">Chat ({d.chat.uiTurns.length} exchanges, last active {when(d.chat.updatedAt)})</h3>
      {d.chat.uiTurns.length === 0 ? <p className="admin-note">No messages.</p> : (
        <div className="transcript">{d.chat.uiTurns.map((t) => (
          <div key={t.id} className="t-exchange">
            <p className="t-user">{t.user}</p>
            {t.tools.length > 0 && <p className="t-tools">{t.tools.map((s) => toolLabel(s.name, s.status, s.errorCode)).join(", ")}</p>}
            <p className="t-genie">{t.text || (t.error ? `(error: ${t.error})` : "")}</p>
          </div>
        ))}</div>
      )}
    </section>
  );
}

function UsersTab() {
  const [q, setQ] = useState("");
  const [includeTest, setIncludeTest] = useState(false);
  const [page, setPage] = useState(1);
  const [list, setList] = useState<UserList | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      void api<UserList>(`/api/admin/users?q=${encodeURIComponent(q)}&page=${page}${includeTest ? "&test=1" : ""}`).then((r) => { if (r.ok) setList(r.data); });
    }, 250);                                     // wait for the typing to pause
    return () => clearTimeout(t);
  }, [q, page, includeTest]);

  return (
    <>
      <div className="admin-filters">
        <label className="sr-only" htmlFor="admin-q">Search by email or name</label>
        <input id="admin-q" type="search" placeholder="Search by email or name" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <label className="check"><input type="checkbox" checked={includeTest} onChange={(e) => { setIncludeTest(e.target.checked); setPage(1); }} /> Include test accounts</label>
      </div>
      {open && <DetailPanel id={open} onClose={() => setOpen(null)} />}
      {!list ? <p className="admin-note">Loading</p> : (
        <>
          <p className="admin-note">{list.total} {list.total === 1 ? "person" : "people"}</p>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Person</th><th>Diet and city</th><th>Orders</th><th>Chat</th><th>Joined</th><th /></tr></thead>
            <tbody>{list.users.map((u) => (
              <tr key={u.id}>
                <td>{u.name ? `${u.name}, ` : ""}{u.email ?? "test account"}{u.is_admin && <span className="badge">admin</span>}{u.is_eval && <span className="badge badge-quiet">test</span>}</td>
                <td>{u.diet}, {u.city}{u.allergens.length ? `, avoids ${u.allergens.join(", ")}` : ""}</td>
                <td>{u.orders}</td>
                <td>{u.chat_turns ? `${u.chat_turns} exchanges, ${when(u.last_chat)}` : "none"}</td>
                <td>{when(u.created_at)}</td>
                <td><button type="button" className="btn btn-quiet" onClick={() => setOpen(u.id)}>Open</button></td>
              </tr>
            ))}</tbody>
          </table></div>
          <Pager page={list.page} pages={list.pages} onPage={setPage} />
        </>
      )}
    </>
  );
}

function OrdersTab() {
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [list, setList] = useState<OrderList | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const load = useCallback(async () => { const r = await api<OrderList>(`/api/admin/orders?status=${status}&page=${page}`); if (r.ok) setList(r.data); }, [status, page]);
  useEffect(() => { void load(); }, [load]);

  async function cancel(o: OrderRow) {
    if (!window.confirm(`Cancel the ${rupees(o.total)} order from ${o.restaurant} for ${o.user_email ?? "a test account"}?`)) return;
    const r = await api<{ message: string }>("/api/admin/orders", { method: "POST", body: { order_id: o.id, action: "cancel" } });
    setMessage(r.ok ? r.data.message : r.error.message);
    void load();
  }

  return (
    <>
      <div className="admin-filters">
        <label htmlFor="admin-status">Show</label>
        <select id="admin-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="all">All orders</option><option value="active">On their way</option><option value="delivered">Delivered</option><option value="cancelled">Cancelled</option>
        </select>
      </div>
      {message && <p className="saved" role="status">{message}</p>}
      {!list ? <p className="admin-note">Loading</p> : (
        <>
          <p className="admin-note">{list.total} orders (the newest {list.window} are searched)</p>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Placed</th><th>Person</th><th>Restaurant</th><th>Items</th><th>Total</th><th>Status</th><th /></tr></thead>
            <tbody>{list.items.map((o) => (
              <tr key={o.id}>
                <td>{when(o.placed_at)}</td><td>{o.user_email ?? "test account"}</td><td>{o.restaurant}</td><td>{o.items}</td><td>{rupees(o.total)}</td><td>{STATUS_LABEL[o.status] ?? o.status}</td>
                <td>{o.can_cancel && <button type="button" className="btn btn-quiet" onClick={() => void cancel(o)}>Cancel</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
          <Pager page={list.page} pages={list.pages} onPage={setPage} />
        </>
      )}
    </>
  );
}

export function AdminConsole() {
  const [gate, setGate] = useState<"checking" | "ok" | "forbidden">("checking");
  const [tab, setTab] = useState<"overview" | "users" | "orders">("overview");

  useEffect(() => {
    void api<Overview>("/api/admin/overview").then((r) => {
      if (r.ok) setGate("ok");
      else if (r.error.status === 401) window.location.replace("/login");
      else setGate("forbidden");
    });
  }, []);

  if (gate === "checking") return <main className="admin"><p className="admin-note">Checking access</p></main>;
  if (gate === "forbidden") return <main className="admin"><h1>Not available</h1><p className="admin-note">This account is not an admin.</p></main>;

  return (
    <main className="admin">
      <h1>Admin</h1>
      <div className="tabs" role="tablist">
        {([["overview", "Overview"], ["users", "People"], ["orders", "Orders"]] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? "tab tab-on" : "tab"} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>
      {tab === "overview" && <OverviewTab />}
      {tab === "users" && <UsersTab />}
      {tab === "orders" && <OrdersTab />}
    </main>
  );
}
