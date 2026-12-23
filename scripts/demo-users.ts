/**
 * Creates three demo accounts for reviewers (safe to run again). Their passwords are published in the
 * README on purpose: these accounts hold nothing but a diet, an allergy and a city.
 *
 *   npm run db:demo-users
 */
import { closePool } from "../src/lib/db";
import { parseProfile } from "../src/lib/profile";
import { listCities, loginUser, registerUser } from "../src/lib/users";

const PASSWORD = "TwiggyDemo-2026";
const DEMOS = [
  { email: "demo.veg@example.com", name: "Demo (vegetarian, peanut allergy)", diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 },
  { email: "demo.jain@example.com", name: "Demo (Jain, gluten allergy)", diet: "jain", allergens: ["gluten"], city: "Mumbai", budget: 600 },
  { email: "demo.nonveg@example.com", name: "Demo (non-vegetarian, shellfish allergy)", diet: "nonveg", allergens: ["shellfish"], city: "Chennai", budget: 800 },
] as const;

async function main() {
  const cities = await listCities();
  for (const d of DEMOS) {
    const parsed = parseProfile({ diet: d.diet, allergens: d.allergens, city: d.city, budget: d.budget, name: d.name }, cities);
    if (!parsed.ok) throw new Error(`${d.email}: ${parsed.errors.join("; ")}`);
    const made = await registerUser(d.email, PASSWORD, parsed.profile);
    if (made.ok) { console.log(`created   ${d.email}`); continue; }
    const again = await loginUser(d.email, PASSWORD);
    console.log(again.ok ? `exists    ${d.email}` : `PROBLEM   ${d.email}: ${made.error}`);
  }
  console.log(`\nPassword for all three: ${PASSWORD}`);
  await closePool();
}
main().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await closePool(); process.exit(1); });
