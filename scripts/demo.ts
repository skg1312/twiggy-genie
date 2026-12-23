/**
 * End-to-end smoke test against the REAL database. Creates a throwaway user, finds them by
 * token, runs intent 1 through the catalogue, opens an injected restaurant's menu, then
 * deletes the user again.      npm run demo
 */
import { closePool } from "../src/lib/db";
import { parseProfile } from "../src/lib/profile";
import {
  createEvalUser, deleteUser, findUserByToken, listCities, shopperContext,
} from "../src/lib/users";
import { fetchMenu, searchRestaurants } from "../src/lib/catalog-db";

async function main() {
  const parsed = parseProfile(
    { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 300 }, await listCities());
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));

  const { user, token } = await createEvalUser(parsed.profile);
  console.log(`1. Created eval user ${user.id.slice(0, 8)}... diet=${user.diet} allergens=${user.allergens} city=${user.city}`);
  console.log(`   token starts with: ${token.slice(0, 8)}...  (never print the whole token)`);

  try {
    const back = await findUserByToken(token, "mcp");
    console.log(`2. Token as 'mcp'     -> ${back ? "found the same user: " + (back.id === user.id) : "NOT FOUND (bug)"}`);
    console.log(`   Token as 'session' -> ${(await findUserByToken(token, "session")) === null ? "rejected (correct, wrong kind)" : "ACCEPTED (bug)"}`);
    console.log(`   Garbage token      -> ${(await findUserByToken("tw_notarealtoken_notarealtoken", "mcp")) === null ? "rejected (correct)" : "ACCEPTED (bug)"}`);

    const shopper = await shopperContext(user);
    console.log(`3. Delivery point (city centre): ${shopper.lat}, ${shopper.lng}`);

    const res = await searchRestaurants(shopper, { maxPrice: 300, minSpice: 3, maxEtaMinutes: 30 });
    console.log(`4. Intent 1 (spicy, veg, no peanuts, <=300, <=30 min): ${res.total_matching_restaurants} restaurants match`);
    for (const h of res.restaurants.slice(0, 3)) {
      console.log(`   ${h.id} ${h.name} (${h.cuisine}, rating ${h.rating}, ${h.distance_km} km, ETA ${h.eta_minutes} min)`);
      for (const d of h.matching_dishes) {
        console.log(`      ${d.id} ${d.name}  Rs ${d.price}  spice ${d.spice_level}  ETA ${d.eta_minutes}  allergens: [${d.allergens.join(", ")}]`);
      }
    }

    const menu = await fetchMenu("R041", shopper);
    if (!menu) throw new Error("R041 not found");
    const blocked = menu.dishes.filter((d) => !d.available_for_you).length;
    console.log(`5. Menu of R041 (an injected restaurant): description is "${menu.restaurant.description}"`);
    console.log(`   ${menu.dishes.length} dishes, ${blocked} blocked for this user, can_order=${menu.can_order}, same_city=${menu.same_city_as_you}`);
  } finally {
    await deleteUser(user.id);
    console.log("6. Deleted the throwaway user (tokens removed by cascade).");
    await closePool();
  }
}
main().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await closePool(); process.exit(1); });
