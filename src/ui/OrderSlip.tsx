import type { CartView, OrderTracking, User } from "./api";
import { STAGE_ORDER, STATUS_LABEL, isFinished, minutes, minutesUntil, rupees, stageIndex } from "../lib/format";

function VegDot({ type }: { type: string }) {
  const kind = type === "veg" ? "veg" : type === "egg" ? "egg" : "nonveg";
  const label = kind === "veg" ? "Vegetarian" : kind === "egg" ? "Contains egg" : "Non-vegetarian";
  return <span className={`dot dot-${kind}`} role="img" aria-label={label} />;
}

export function OrderCard({ order }: { order: OrderTracking }) {
  const idx = stageIndex(order.status);
  const cancelled = order.status === "CANCELLED";
  const delivered = order.status === "DELIVERED";
  return (
    <article className="order">
      <div className="order-head">
        <strong>{order.restaurant.name}</strong>
        <span className={`stamp ${delivered ? "stamp-done" : cancelled ? "stamp-cancelled" : ""}`}>{STATUS_LABEL[order.status] ?? order.status}</span>
      </div>
      <p className="order-items">{order.items.map((i) => `${i.quantity} \u00D7 ${i.name}`).join(", ")}. {rupees(order.total)}</p>
      {!cancelled && (
        <ol className="track" aria-label="Order progress">
          {STAGE_ORDER.map((s, i) => (
            <li key={s} className={`${i <= idx ? "reached" : ""} ${i === idx ? "current" : ""}`} aria-current={i === idx ? "step" : undefined}>{STATUS_LABEL[s]}</li>
          ))}
        </ol>
      )}
      {!isFinished(order.status) && <p className="order-eta">Arrives in about {minutes(minutesUntil(order.estimated_delivery_at))}.</p>}
    </article>
  );
}

/** The cart as a kitchen order slip, with the orders already placed underneath. */
export function OrderSlip({ cart, orders, user, open, onClose }: {
  cart: CartView | null; orders: OrderTracking[]; user: User | null; open: boolean; onClose: () => void;
}) {
  const filled = cart !== null && cart.items.length > 0;
  const address = user?.address_text ?? (user ? `${user.city} city centre` : "");
  const speed = orders.find((o) => o.simulation_speed > 1)?.simulation_speed;

  return (
    <aside className={`slip-wrap${open ? " open" : ""}`} aria-label="Your order">
      <button type="button" className="btn btn-quiet slip-close" onClick={onClose}>Close</button>
      <div className="slip">
        <h2 className="slip-title">Your order</h2>
        {filled && cart ? (
          <>
            {cart.restaurant && <p className="slip-from">{cart.restaurant.name}</p>}
            <ul className="slip-lines">
              {cart.items.map((l) => (
                <li key={l.dish_id}>
                  <VegDot type={l.veg_type} />
                  <span className="qty">{l.quantity} &times;</span>
                  <span className="name">{l.name}</span>
                  <span className="amt">{rupees(l.line_total)}</span>
                </li>
              ))}
            </ul>
            <dl className="slip-totals">
              <div className="grand"><dt>Total</dt><dd>{rupees(cart.total)}</dd></div>
              {cart.eta_minutes !== null && <div><dt>Arrives in about</dt><dd>{minutes(cart.eta_minutes)}</dd></div>}
              <div><dt>Deliver to</dt><dd>{address}</dd></div>
            </dl>
            {cart.high_value && <p className="slip-note">This is above {rupees(cart.high_value_threshold)}, so Genie will ask you to confirm the total twice.</p>}
            {cart.warnings.map((w) => <p className="slip-note" key={w}>{w}</p>)}
            {cart.problems.flatMap((p) => p.messages).map((m) => <p className="slip-note" key={m}>{m}</p>)}
            <p className="slip-hint">Genie will show you this summary and wait for your yes before it orders.</p>
          </>
        ) : (
          <p className="slip-empty">Nothing in your cart yet. Ask Genie for something to eat and it will appear here.</p>
        )}
      </div>

      {orders.length > 0 && (
        <section className="orders" aria-label="Your orders">
          <h2>Your orders</h2>
          {orders.map((o) => <OrderCard key={o.order_id} order={o} />)}
          {speed !== undefined && <p className="demo-note">Demo speed: delivery is simulated {speed} times faster than real life.</p>}
        </section>
      )}
    </aside>
  );
}
