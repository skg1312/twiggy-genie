"use client";

import { ALLERGEN_OPTIONS, CITIES, DIET_OPTIONS } from "../lib/options";
import type { ProfileForm } from "../lib/profile-form";

/** The fields shared by sign-up and the profile page. Controlled: the parent owns the values. */
export function ProfileFields({ value, onChange }: { value: ProfileForm; onChange: (next: ProfileForm) => void }) {
  const set = (patch: Partial<ProfileForm>) => onChange({ ...value, ...patch });
  const toggleAllergen = (a: string) =>
    set({ allergens: value.allergens.includes(a) ? value.allergens.filter((x) => x !== a) : [...value.allergens, a] });

  return (
    <>
      <div className="field">
        <label htmlFor="pf-name">Your name <span className="hint">(optional)</span></label>
        <input id="pf-name" type="text" autoComplete="name" maxLength={80} value={value.name} onChange={(e) => set({ name: e.target.value })} />
      </div>

      <fieldset>
        <legend>What do you eat?</legend>
        <div className="choices">
          {DIET_OPTIONS.map((o) => (
            <label key={o.value} className="choice">
              <input type="radio" name="diet" value={o.value} checked={value.diet === o.value} onChange={() => set({ diet: o.value })} />
              <span className="choice-label">{o.label}</span>
              <span className="choice-hint">{o.hint}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>Any allergies? <span className="hint">Genie will never add a dish that contains these.</span></legend>
        <div className="chips">
          {ALLERGEN_OPTIONS.map((o) => (
            <label key={o.value} className="chip">
              <input type="checkbox" checked={value.allergens.includes(o.value)} onChange={() => toggleAllergen(o.value)} />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="field">
        <label htmlFor="pf-city">City</label>
        <select id="pf-city" value={value.city} onChange={(e) => set({ city: e.target.value })}>
          {CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>

      <div className="field">
        <label htmlFor="pf-budget">Usual budget per order <span className="hint">(optional, in rupees)</span></label>
        <input id="pf-budget" type="text" inputMode="numeric" placeholder="500" value={value.budget} onChange={(e) => set({ budget: e.target.value })} />
      </div>

      <div className="field">
        <label htmlFor="pf-address">Delivery address <span className="hint">(optional; without one, Genie delivers to the city centre)</span></label>
        <input id="pf-address" type="text" autoComplete="street-address" maxLength={200} value={value.address} onChange={(e) => set({ address: e.target.value })} />
      </div>
    </>
  );
}
