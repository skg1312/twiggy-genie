/**
 * Database loaders for the catalogue. They fetch rows and convert them to the plain shapes
 * that catalog.ts expects. NOTE: Postgres returns NUMERIC columns (ratings) as strings,
 * so every number is converted explicitly here.
 */
import { query } from "./db";
import {
  buildMenu, searchCatalog,
  type CatalogRow, type MenuDishRow, type MenuRestaurantRow, type MenuView,
  type SearchFilters, type SearchResponse, type ShopperContext,
} from "./catalog";
import type { VegType } from "./types";

type Raw = Record<string, any>;

export function mapCatalogRow(r: Raw): CatalogRow {
  return {
    restaurant_id: r.restaurant_id, restaurant_name: r.restaurant_name, city: r.city, cuisine: r.cuisine,
    restaurant_rating: Number(r.restaurant_rating), price_band: Number(r.price_band),
    description_safe: r.description_safe,
    r_lat: Number(r.r_lat), r_lng: Number(r.r_lng), is_open: r.is_open === true,
    dish_id: r.dish_id, dish_name: r.dish_name, veg_type: r.veg_type as VegType,
    jain_friendly: r.jain_friendly === true, spice_level: Number(r.spice_level),
    allergens: Array.isArray(r.allergens) ? r.allergens : [],
    price: Number(r.price), prep_minutes: Number(r.prep_minutes), dish_rating: Number(r.dish_rating),
  };
}

export function mapMenuRestaurant(r: Raw): MenuRestaurantRow {
  return {
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: Number(r.rating),
    price_band: Number(r.price_band), description_safe: r.description_safe,
    open_hours: r.open_hours, is_open: r.is_open === true, lat: Number(r.lat), lng: Number(r.lng),
  };
}

export function mapMenuDish(d: Raw): MenuDishRow {
  return {
    id: d.id, name: d.name, veg_type: d.veg_type as VegType, jain_friendly: d.jain_friendly === true,
    spice_level: Number(d.spice_level), allergens: Array.isArray(d.allergens) ? d.allergens : [],
    price: Number(d.price), prep_minutes: Number(d.prep_minutes), rating: Number(d.rating),
  };
}

/** All dishes of all OPEN restaurants in a city (at most a few hundred rows). */
export async function fetchCatalogRows(city: string): Promise<CatalogRow[]> {
  const rows = await query(
    `SELECT r.id AS restaurant_id, r.name AS restaurant_name, r.city, r.cuisine,
            r.rating AS restaurant_rating, r.price_band, r.description_safe,
            r.lat AS r_lat, r.lng AS r_lng, r.is_open,
            d.id AS dish_id, d.name AS dish_name, d.veg_type, d.jain_friendly, d.spice_level,
            d.allergens, d.price, d.prep_minutes, d.rating AS dish_rating
       FROM restaurants r JOIN dishes d ON d.restaurant_id = r.id
      WHERE r.city = $1 AND r.is_open`,
    [city],
  );
  return rows.map(mapCatalogRow);
}

export async function searchRestaurants(user: ShopperContext, filters: SearchFilters): Promise<SearchResponse> {
  return searchCatalog(await fetchCatalogRows(user.city), user, filters);
}

/** Note: description_safe only. description_raw is never selected anywhere in the app. */
export async function fetchMenu(restaurantId: string, user: ShopperContext): Promise<MenuView | null> {
  const rs = await query(
    `SELECT id, name, city, cuisine, rating, price_band, description_safe, open_hours, is_open, lat, lng
       FROM restaurants WHERE id = $1`, [restaurantId]);
  if (rs.length === 0) return null;
  const ds = await query(
    `SELECT id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
       FROM dishes WHERE restaurant_id = $1 ORDER BY id`, [restaurantId]);
  return buildMenu(mapMenuRestaurant(rs[0]!), ds.map(mapMenuDish), user);
}
