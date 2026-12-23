/**
 * Order lifecycle. Pure functions: no database, no clock of their own (the caller passes "now").
 *
 * PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED   (or CANCELLED)
 *
 * The status is COMPUTED from how long ago the order was placed, not stored. That is the
 * "simulator" the brief asks for, and it needs no background worker, so it works on
 * serverless hosting and can never get stuck or out of sync.
 *
 * SIMULATED minutes: the timeline below is in "order minutes" (what the user is told, e.g.
 * "ETA 32 min"). SIM_SPEED says how many order minutes pass per real minute, so a demo does
 * not need a real 30-minute wait. Default 10 => a 30-minute delivery finishes in 3 real minutes.
 */

export const ORDER_STATUSES = [
  "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const DEFAULT_SIM_SPEED = 10;

/** Reads SIM_SPEED; falls back to the default for anything that is not a sensible positive number. */
export function resolveSimSpeed(raw: unknown): number {
  const n = typeof raw === "string" || typeof raw === "number" ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_SIM_SPEED;
  return Math.min(1000, Math.max(0.1, n));
}
export const getSimSpeed = () => resolveSimSpeed(process.env.SIM_SPEED);

// ------------------------------------------------------------------ timeline

export interface Timeline {
  acceptedAt: number;          // order-minutes after placing
  preparingAt: number;
  outForDeliveryAt: number;    // food is ready and the rider leaves: when prep time is over
  deliveredAt: number;         // = the ETA quoted to the user
}

export function timelineFor(prepMinutes: number, etaMinutes: number): Timeline {
  const outForDeliveryAt = Math.max(prepMinutes, 3);               // always after PREPARING starts
  return {
    acceptedAt: 1,
    preparingAt: 2,
    outForDeliveryAt,
    deliveredAt: Math.max(etaMinutes, outForDeliveryAt + 1),
  };
}

function statusAt(t: number, tl: Timeline): Exclude<OrderStatus, "CANCELLED"> {
  if (t >= tl.deliveredAt) return "DELIVERED";
  if (t >= tl.outForDeliveryAt) return "OUT_FOR_DELIVERY";
  if (t >= tl.preparingAt) return "PREPARING";
  if (t >= tl.acceptedAt) return "ACCEPTED";
  return "PLACED";
}

// ------------------------------------------------------------------ order data

export interface OrderItemSnapshot {
  dish_id: string; name: string; unit_price: number; quantity: number; line_total: number; prep_minutes: number;
}

/** An order row as loaded from the database (already converted to plain JS types). */
export interface OrderRow {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItemSnapshot[];
  total: number;
  eta_minutes: number;
  delivery_text: string | null;
  placed_at: Date;
  cancelled_at: Date | null;
  db_now: Date;                 // "now" according to the DATABASE, so clock differences cannot reorder stages
}

function timelineOf(o: OrderRow): Timeline {
  const prep = o.items.length > 0 ? Math.max(...o.items.map((i) => i.prep_minutes)) : Math.max(1, o.eta_minutes - 1);
  return timelineFor(prep, o.eta_minutes);
}

function orderMinutesElapsed(o: OrderRow, now: Date, speed: number): number {
  return Math.max(0, ((now.getTime() - o.placed_at.getTime()) / 60_000) * speed);
}

export function computeStatus(o: OrderRow, now: Date, speed: number): OrderStatus {
  if (o.cancelled_at) return "CANCELLED";
  return statusAt(orderMinutesElapsed(o, now, speed), timelineOf(o));
}

/** The rider has not picked the food up yet. */
export function canCancel(status: OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED" || status === "PREPARING";
}

// ------------------------------------------------------------------ what track_order returns

export interface OrderTracking {
  order_id: string;
  status: OrderStatus;
  restaurant: { id: string; name: string };
  items: { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
  delivery_to: string;
  placed_at: string;
  eta_minutes: number;                      // quoted when the order was placed
  eta_remaining_minutes: number | null;     // null once cancelled
  estimated_delivery_at: string;            // real clock time (the simulation runs at simulation_speed)
  can_cancel: boolean;
  cancelled_at: string | null;
  stages: { status: Exclude<OrderStatus, "CANCELLED">; at: string; reached: boolean }[];
  simulation_speed: number;
}

export function buildTracking(o: OrderRow, speed: number = getSimSpeed()): OrderTracking {
  const now = o.db_now;
  const tl = timelineOf(o);
  const status = computeStatus(o, now, speed);
  const t = orderMinutesElapsed(o, now, speed);
  const atMs = (orderMinutes: number) => o.placed_at.getTime() + (orderMinutes * 60_000) / speed;
  const cutoff = o.cancelled_at ? o.cancelled_at.getTime() : now.getTime();

  const stageDefs: [Exclude<OrderStatus, "CANCELLED">, number][] = [
    ["PLACED", 0], ["ACCEPTED", tl.acceptedAt], ["PREPARING", tl.preparingAt],
    ["OUT_FOR_DELIVERY", tl.outForDeliveryAt], ["DELIVERED", tl.deliveredAt],
  ];

  return {
    order_id: o.id,
    status,
    restaurant: { id: o.restaurant_id, name: o.restaurant_name },
    items: o.items.map((i) => ({
      dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price, line_total: i.line_total,
    })),
    total: o.total,
    delivery_to: o.delivery_text ?? "your saved address",
    placed_at: o.placed_at.toISOString(),
    eta_minutes: o.eta_minutes,
    eta_remaining_minutes: status === "CANCELLED" ? null : Math.max(0, Math.ceil(tl.deliveredAt - t)),
    estimated_delivery_at: new Date(atMs(tl.deliveredAt)).toISOString(),
    can_cancel: canCancel(status),
    cancelled_at: o.cancelled_at ? o.cancelled_at.toISOString() : null,
    stages: stageDefs.map(([s, m]) => ({ status: s, at: new Date(atMs(m)).toISOString(), reached: atMs(m) <= cutoff })),
    simulation_speed: speed,
  };
}
