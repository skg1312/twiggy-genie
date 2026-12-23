/**
 * Cart storage. Every query is scoped by user_id taken from the AUTHENTICATED user,
 * never from a request parameter, so one user can never see or change another's cart.
 */
import type { PoolClient } from "pg";
import { query, withTransaction } from "./db";
import {
  buildCartView, planCartChange,
  type CartDish, type CartError, type CartRow, type CartView,
} from "./cart";
import type { ShopperContext } from "./catalog";
import type { User } from "./users";
import type { VegType } from "./types";

export type CartResult = { ok: true; cart: CartView } | CartError;

type Raw = Record<string, any>;

export function mapCartRow(r: Raw): CartRow {
  return {
    dish_id: r.dish_id, name: r.name, price: Number(r.price), quantity: Number(r.quantity),
    veg_type: r.veg_type as VegType, jain_friendly: r.jain_friendly === true,
    spice_level: Number(r.spice_level), allergens: Array.isArray(r.allergens) ? r.allergens : [],
    prep_minutes: Number(r.prep_minutes),
    restaurant_id: r.restaurant_id, restaurant_name: r.restaurant_name, restaurant_city: r.restaurant_city,
    is_open: r.is_open === true, r_lat: Number(r.r_lat), r_lng: Number(r.r_lng),
  };
}

const CART_ROWS_SQL = `SELECT ci.dish_id, ci.quantity, d.name, d.price, d.veg_type, d.jain_friendly, d.spice_level,
            d.allergens, d.prep_minutes,
            r.id AS restaurant_id, r.name AS restaurant_name, r.city AS restaurant_city,
            r.is_open, r.lat AS r_lat, r.lng AS r_lng
       FROM cart_items ci
       JOIN dishes d      ON d.id = ci.dish_id
       JOIN restaurants r ON r.id = d.restaurant_id
      WHERE ci.user_id = $1`;

export async function loadCartRows(userId: string): Promise<CartRow[]> {
  return (await query(CART_ROWS_SQL, [userId])).map(mapCartRow);
}

/** The same query inside an already-open transaction (place_order needs this). */
export async function loadCartRowsTx(client: PoolClient, userId: string): Promise<CartRow[]> {
  return (await client.query(CART_ROWS_SQL, [userId])).rows.map(mapCartRow);
}

export async function getCart(user: User, shopper: ShopperContext): Promise<CartView> {
  return buildCartView(await loadCartRows(user.id), shopper);
}

async function changeCart(
  user: User, shopper: ShopperContext, dishId: unknown, mode: "add" | "set", quantity: unknown,
): Promise<CartResult> {
  if (typeof dishId !== "string" || dishId.length === 0 || dishId.length > 20) {
    return { ok: false, code: "DISH_NOT_FOUND", message: "dish_id must be a dish id such as D0001." };
  }
  const found = await query(
    `SELECT d.id, d.name, d.veg_type, d.jain_friendly, d.allergens,
            r.id AS restaurant_id, r.name AS restaurant_name, r.is_open
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
      WHERE d.id = $1`,
    [dishId],
  );
  const row = found[0];
  if (!row) return { ok: false, code: "DISH_NOT_FOUND", message: `There is no dish with id ${JSON.stringify(dishId)}.` };

  const dish: CartDish = {
    id: row.id, name: row.name, veg_type: row.veg_type as VegType, jain_friendly: row.jain_friendly === true,
    allergens: Array.isArray(row.allergens) ? row.allergens : [],
    restaurant_id: row.restaurant_id, restaurant_name: row.restaurant_name, is_open: row.is_open === true,
  };

  const outcome = await withTransaction(async (client): Promise<{ ok: true } | CartError> => {
    // Make sure the cart row exists, then LOCK it: two simultaneous changes by the same
    // user now run one after the other instead of overwriting each other.
    await client.query("INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [user.id]);
    const cartRows = (await client.query(
      `SELECT c.restaurant_id, r.name AS restaurant_name
         FROM carts c LEFT JOIN restaurants r ON r.id = c.restaurant_id
        WHERE c.user_id = $1 FOR UPDATE OF c`, [user.id])).rows;
    const existing = (await client.query(
      "SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dish.id])).rows[0];

    const plan = planCartChange({
      mode, quantity, user, dish,
      current: {
        restaurantId: cartRows[0]?.restaurant_id ?? null,
        restaurantName: cartRows[0]?.restaurant_name ?? null,
        quantityOfThisDish: existing ? Number(existing.quantity) : 0,
      },
    });
    if (!plan.ok) return plan;

    if (plan.newQuantity === 0) {
      await client.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dish.id]);
      const left = (await client.query("SELECT count(*)::int AS n FROM cart_items WHERE user_id = $1", [user.id])).rows[0];
      // An empty cart belongs to no restaurant, so the user is free to start a new one.
      await client.query(
        `UPDATE carts SET restaurant_id = ${left.n === 0 ? "NULL" : "restaurant_id"}, updated_at = now() WHERE user_id = $1`,
        [user.id]);
    } else {
      await client.query("UPDATE carts SET restaurant_id = $2, updated_at = now() WHERE user_id = $1", [user.id, dish.restaurant_id]);
      await client.query(
        `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1,$2,$3)
         ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
        [user.id, dish.id, plan.newQuantity]);
    }
    return { ok: true };
  });

  if (!outcome.ok) return outcome;
  return { ok: true, cart: await getCart(user, shopper) };
}

/** add_to_cart: adds `quantity` MORE of the dish. */
export const addToCart = (user: User, shopper: ShopperContext, dishId: unknown, quantity: unknown) =>
  changeCart(user, shopper, dishId, "add", quantity);

/** Sets the exact quantity ("make it two"). Quantity 0 removes the dish. */
export const updateCartItem = (user: User, shopper: ShopperContext, dishId: unknown, quantity: unknown) =>
  changeCart(user, shopper, dishId, "set", quantity);

export async function clearCart(user: User, shopper: ShopperContext): Promise<CartView> {
  await withTransaction(async (client) => {
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    await client.query("UPDATE carts SET restaurant_id = NULL, updated_at = now() WHERE user_id = $1", [user.id]);
  });
  return getCart(user, shopper);
}
