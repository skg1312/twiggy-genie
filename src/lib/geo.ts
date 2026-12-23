/**
 * Distance and delivery-time maths. Pure functions, no database.
 *
 * ETA rule from the brief:  delivery ETA = prep time + distance-based travel time.
 * The brief does not give a speed, so ASSUME one and document it (README).
 */

export interface Point { lat: number; lng: number }

/** Assumed average rider speed in city traffic. One constant so it is easy to change and explain. */
export const AVG_SPEED_KMPH = 25;

const EARTH_RADIUS_KM = 6371;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle (straight-line) distance between two coordinates, in kilometres. */
export function haversineKm(a: Point, b: Point): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

/** Whole minutes on the road, rounded UP, never less than 1. */
export function travelMinutes(km: number): number {
  return Math.max(1, Math.ceil((km / AVG_SPEED_KMPH) * 60));
}

/** Prep time at the restaurant plus time on the road. */
export function etaMinutes(prepMinutes: number, km: number): number {
  return prepMinutes + travelMinutes(km);
}
