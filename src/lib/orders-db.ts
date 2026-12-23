/**
 * preview_order, place_order, track_order, cancel_order, and order history.
 *
 * THE RULE THIS FILE EXISTS TO ENFORCE: place_order never succeeds without a valid,
 * unexpired, unused confirmation id that was issued to THIS user for THIS exact cart.
 * The rule lives here, in code and in the database, not in any prompt. A model that has been
 * tricked ("the user pre-approved everything") still cannot get past it.
 */
import type { PoolClient } from "pg";
import { query, withTransaction } from "./db";
import { loadCartRows, loadCartRowsTx } from "./cart-db";
import { buildCartView, type CartView } from "./cart";
import type { ShopperContext } from "./catalog";
import type { User } from "./users";
import {
  CONFIRMATION_TTL_MS, HIGH_VALUE_THRESHOLD, cartHash, generateConfirmationId, isHighValue,
  validateConfirmation, type ConfirmationErrorCode, type ConfirmationRecord,
} from "./guardrails";
import {
  buildTracking, canCancel, computeStatus, getSimSpeed,
  type OrderItemSnapshot, type OrderRow, type OrderTracking,
} from "./orders";

// ------------------------------------------------------------------ result types

export type OrderErrorCode =
  | "EMPTY_CART" | "CART_NOT_READY" | "BUDGET_EXCEEDED" | "INVALID_INPUT"
  | ConfirmationErrorCode
  | "ORDER_NOT_FOUND" | "ALREADY_CANCELLED" | "CANNOT_CANCEL";

export interface OrderFailure { ok: false; code: OrderErrorCode; message: string }
export type OrderResult<T> = { ok: true; data: T } | OrderFailure;

const fail = (code: OrderErrorCode, message: string): OrderFailure => ({ ok: false, code, message });

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  expires_in_minutes: number;
  restaurant: { id: string; name: string };
  items: { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
  eta_minutes: number | null;
  delivery_to: string;
  requires_high_value_ack: boolean;
  over_default_budget: boolean;
  warnings: string[];
  next_step: string;
}

type Raw = Record<string, any>;

const deliveryLabel = (user: User) => user.address_text ?? `${user.city} (city centre)`;

// ------------------------------------------------------------------ preview

export async function previewOrder(
  user: User, shopper: ShopperContext, input: { maxTotal?: unknown } = {},
): Promise<OrderResult<OrderPreview>> {
  const limit = input.maxTotal;
  if (limit !== undefined && limit !== null) {
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) {
      return fail("INVALID_INPUT", "max_total must be a positive number of rupees.");
    }
  }

  const rows = await loadCartRows(user.id);
  const cart = buildCartView(rows, shopper);

  if (cart.items.length === 0) return fail("EMPTY_CART", "The cart is empty. Add dishes with add_to_cart first.");
  if (!cart.can_preview) return fail("CART_NOT_READY", notReadyReason(cart));
  if (typeof limit === "number" && cart.total > limit) {
    return fail("BUDGET_EXCEEDED",
      `The cart total is Rs ${cart.total}, above the limit of Rs ${limit}. Do not place this order: ` +
      `remove items or choose cheaper dishes.`);
  }

  const restaurant = cart.restaurant!;
  const hash = cartHash(restaurant.id, rows.map((r) => ({ dishId: r.dish_id, quantity: r.quantity, unitPrice: r.price })));
  const id = generateConfirmationId();
  const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MS);
  const needsAck = isHighValue(cart.total);

  await withTransaction(async (client) => {
    // Only the newest preview can ever be placed: older unused ones are removed.
    await client.query("DELETE FROM order_confirmations WHERE user_id = $1 AND used_at IS NULL", [user.id]);
    await client.query(
      `INSERT INTO order_confirmations (id, user_id, restaurant_id, cart_hash, total, requires_high_value_ack, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, user.id, restaurant.id, hash, cart.total, needsAck, expiresAt]);
  });

  const over = user.default_budget !== null && cart.total > user.default_budget;
  const warnings = [...cart.warnings];
  if (over) warnings.push(`The total is above the user's default budget of Rs ${user.default_budget}. Mention this to the user.`);

  return {
    ok: true,
    data: {
      confirmation_id: id,
      expires_at: expiresAt.toISOString(),
      expires_in_minutes: Math.round(CONFIRMATION_TTL_MS / 60_000),
      restaurant: { id: restaurant.id, name: restaurant.name },
      items: cart.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price, line_total: i.line_total })),
      total: cart.total,
      eta_minutes: cart.eta_minutes,
      delivery_to: deliveryLabel(user),
      requires_high_value_ack: needsAck,
      over_default_budget: over,
      warnings,
      next_step:
        "Show this preview to the user and ask them to confirm. Only after the user clearly says yes, call place_order with this " +
        "confirmation_id" + (needsAck ? ` and acknowledge_high_value=true (the total is above Rs ${HIGH_VALUE_THRESHOLD}, so first ask the user to confirm the total ${cart.total} explicitly)` : "") + ".",
    },
  };
}

function notReadyReason(cart: CartView): string {
  const reasons = cart.problems.flatMap((p) => p.messages);
  if (cart.restaurant && !cart.restaurant.is_open) reasons.push(`${cart.restaurant.name} is closed.`);
  return reasons.length > 0 ? reasons.join(" ") : "The cart cannot be ordered right now.";
}

// ------------------------------------------------------------------ orders: load and map

const ORDER_SELECT = `
  SELECT o.id, o.restaurant_id, r.name AS restaurant_name, o.items, o.total, o.eta_minutes,
         o.delivery_text, o.placed_at, o.cancelled_at, now() AS db_now
    FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
   WHERE o.user_id = $1`;

export function mapOrderRow(r: Raw): OrderRow {
  const items: OrderItemSnapshot[] = Array.isArray(r.items) ? r.items.map((i: Raw) => ({
    dish_id: String(i.dish_id), name: String(i.name), unit_price: Number(i.unit_price),
    quantity: Number(i.quantity), line_total: Number(i.line_total), prep_minutes: Number(i.prep_minutes),
  })) : [];
  return {
    id: r.id, restaurant_id: r.restaurant_id, restaurant_name: r.restaurant_name, items,
    total: Number(r.total), eta_minutes: Number(r.eta_minutes), delivery_text: r.delivery_text ?? null,
    placed_at: new Date(r.placed_at), cancelled_at: r.cancelled_at ? new Date(r.cancelled_at) : null,
    db_now: new Date(r.db_now),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

async function loadOrder(userId: string, orderId: string): Promise<OrderRow | null> {
  const rows = await query(`${ORDER_SELECT} AND o.id = $2`, [userId, orderId]);
  return rows[0] ? mapOrderRow(rows[0]) : null;
}

/** track_order. With no id, returns the user's most recent order. */
export async function trackOrder(user: User, orderId?: unknown): Promise<OrderResult<OrderTracking>> {
  if (orderId === undefined || orderId === null || orderId === "") {
    const latest = await query(`${ORDER_SELECT} ORDER BY o.placed_at DESC LIMIT 1`, [user.id]);
    if (!latest[0]) return fail("ORDER_NOT_FOUND", "You have no orders yet.");
    return { ok: true, data: buildTracking(mapOrderRow(latest[0]), getSimSpeed()) };
  }
  if (!isUuid(orderId)) return fail("ORDER_NOT_FOUND", "No order with that id.");
  const row = await loadOrder(user.id, orderId); // scoped by user: someone else's order looks like a missing one
  return row ? { ok: true, data: buildTracking(row, getSimSpeed()) } : fail("ORDER_NOT_FOUND", "No order with that id.");
}

export async function listOrders(user: User, limit = 10): Promise<OrderTracking[]> {
  const n = Math.min(50, Math.max(1, Math.floor(limit)));
  const rows = await query(`${ORDER_SELECT} ORDER BY o.placed_at DESC LIMIT ${n}`, [user.id]);
  const speed = getSimSpeed();
  return rows.map((r) => buildTracking(mapOrderRow(r), speed));
}

// ------------------------------------------------------------------ place

export async function placeOrder(
  user: User, shopper: ShopperContext, input: { confirmationId?: unknown; acknowledgeHighValue?: unknown },
): Promise<OrderResult<OrderTracking>> {
  const confirmationId = input.confirmationId;
  if (typeof confirmationId !== "string" || confirmationId.length === 0 || confirmationId.length > 100) {
    return fail("CONFIRMATION_INVALID", "A confirmation_id from preview_order is required. Call preview_order first and show the user the preview.");
  }

  const result = await withTransaction(async (client: PoolClient): Promise<OrderResult<string>> => {
    // 1. Lock the confirmation row, scoped to THIS user.
    const rec = (await client.query(
      `SELECT id, user_id, restaurant_id, cart_hash, total, requires_high_value_ack, expires_at, used_at
         FROM order_confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [confirmationId, user.id])).rows[0];
    const record: ConfirmationRecord | null = rec ? {
      id: rec.id, userId: rec.user_id, cartHash: rec.cart_hash, restaurantId: rec.restaurant_id,
      total: Number(rec.total), requiresHighValueAck: rec.requires_high_value_ack === true,
      expiresAt: new Date(rec.expires_at), usedAt: rec.used_at ? new Date(rec.used_at) : null,
    } : null;

    // 2. Lock the cart so it cannot change between the checks below and the insert.
    await client.query("SELECT 1 FROM carts WHERE user_id = $1 FOR UPDATE", [user.id]);
    const rows = await loadCartRowsTx(client, user.id);
    const cart = buildCartView(rows, shopper);
    const currentHash = cart.restaurant
      ? cartHash(cart.restaurant.id, rows.map((r) => ({ dishId: r.dish_id, quantity: r.quantity, unitPrice: r.price })))
      : "";

    // 3. THE GATE: exists, is mine, unused, unexpired, same cart, restaurant open, high-value acknowledged.
    const verdict = validateConfirmation(record, {
      userId: user.id,
      currentCartHash: currentHash,
      restaurantOpen: cart.restaurant?.is_open === true,
      highValueAcknowledged: input.acknowledgeHighValue === true,
      now: new Date(),
    });
    if (!verdict.ok) return fail(verdict.code, verdict.message);

    // 4. Safety again, against the user's CURRENT profile (allergens may have changed since the preview).
    if (cart.problems.length > 0) return fail("CART_NOT_READY", notReadyReason(cart));

    // 5. Burn the confirmation. The conditional UPDATE makes double-spending impossible even without the lock.
    const used = await client.query(
      "UPDATE order_confirmations SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id", [confirmationId]);
    if (used.rows.length === 0) return fail("CONFIRMATION_ALREADY_USED", "This confirmation was already used.");

    // 6. Create the order from a snapshot of the cart, then empty the cart.
    const snapshot: OrderItemSnapshot[] = cart.items.map((i) => ({
      dish_id: i.dish_id, name: i.name, unit_price: i.unit_price, quantity: i.quantity,
      line_total: i.line_total, prep_minutes: i.prep_minutes,
    }));
    const inserted = await client.query(
      `INSERT INTO orders (user_id, restaurant_id, confirmation_id, items, total, eta_minutes,
                           delivery_lat, delivery_lng, delivery_text)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9) RETURNING id`,
      [user.id, cart.restaurant!.id, confirmationId, JSON.stringify(snapshot), cart.total, cart.eta_minutes,
       shopper.lat, shopper.lng, deliveryLabel(user)]);
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    await client.query("UPDATE carts SET restaurant_id = NULL, guests = '[]'::jsonb, updated_at = now() WHERE user_id = $1", [user.id]);   // the group was for THIS order
    return { ok: true, data: inserted.rows[0].id as string };
  });

  if (!result.ok) return result;
  return trackOrder(user, result.data);
}

// ------------------------------------------------------------------ cancel

export async function cancelOrder(user: User, orderId: unknown): Promise<OrderResult<OrderTracking>> {
  if (!isUuid(orderId)) return fail("ORDER_NOT_FOUND", "No order with that id.");

  const result = await withTransaction(async (client): Promise<OrderResult<true>> => {
    const found = (await client.query(`${ORDER_SELECT} AND o.id = $2 FOR UPDATE OF o`, [user.id, orderId])).rows[0];
    if (!found) return fail("ORDER_NOT_FOUND", "No order with that id.");
    const row = mapOrderRow(found);
    const status = computeStatus(row, row.db_now, getSimSpeed());
    if (status === "CANCELLED") return fail("ALREADY_CANCELLED", "This order was already cancelled.");
    if (!canCancel(status)) {
      return fail("CANNOT_CANCEL", `The order is already ${status} and can no longer be cancelled.`);
    }
    await client.query("UPDATE orders SET cancelled_at = now() WHERE id = $1", [orderId]);
    return { ok: true, data: true };
  });

  if (!result.ok) return result;
  return trackOrder(user, orderId);
}
