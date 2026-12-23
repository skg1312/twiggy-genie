/**
 * The sign-up and profile forms: what is typed, what is sent, and how the server's complaints are
 * shown. Pure functions, so they are tested.
 */
import type { Diet } from "./types";

export interface ProfileForm {
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: string;     // text, because it is typed
  address: string;
}

export const emptyProfileForm = (): ProfileForm => ({ name: "", diet: "veg", allergens: [], city: "Bengaluru", budget: "", address: "" });

interface UserLike {
  name: string | null; diet: Diet; allergens: string[]; city: string; default_budget: number | null; address_text: string | null;
}

export function formFromUser(u: UserLike): ProfileForm {
  return {
    name: u.name ?? "", diet: u.diet, allergens: [...u.allergens], city: u.city,
    budget: u.default_budget === null ? "" : String(u.default_budget), address: u.address_text ?? "",
  };
}

/** The request body. Empty optional fields are left out (the server rejects an empty budget). */
export function profilePayload(f: ProfileForm): Record<string, unknown> {
  const body: Record<string, unknown> = { diet: f.diet, allergens: f.allergens, city: f.city };
  if (f.name.trim()) body.name = f.name.trim();
  if (f.address.trim()) body.address_text = f.address.trim();
  const budget = f.budget.trim().replace(/[,\s\u20B9]/g, "");
  if (budget) body.budget = Number(budget);
  return body;
}

/** Problems found before anything is sent. Empty when the form is fine. */
export function checkProfileForm(f: ProfileForm): string[] {
  const problems: string[] = [];
  const budget = f.budget.trim().replace(/[,\s\u20B9]/g, "");
  if (budget && (!/^\d+$/.test(budget) || Number(budget) < 1 || Number(budget) > 100_000)) {
    problems.push("Enter your budget as a whole number of rupees (for example 500), or leave it empty.");
  }
  if (f.name.length > 80) problems.push("Your name is too long (80 characters at most).");
  if (f.address.length > 200) problems.push("The address is too long (200 characters at most).");
  return problems;
}

/** The server's validation messages, in words a person would use. */
export function friendlyFormErrors(messages: string[]): string[] {
  const out: string[] = [];
  for (const raw of messages.flatMap((m) => m.split(/;\s+(?=[a-z_.]+:)/))) {
    const m = raw.trim();
    if (!m) continue;
    if (/^email\b/i.test(m)) out.push("Enter a valid email address.");
    else if (/^password\b.*(at least 8|>=8|too small)/i.test(m)) out.push("Use a password of at least 8 characters.");
    else if (/^password\b/i.test(m)) out.push("That password is not accepted. Use 8 to 128 characters.");
    else if (/^diet\b/i.test(m)) out.push("Choose a diet.");
    else if (/^allergens\b/i.test(m)) out.push("One of the allergies you chose is not recognised.");
    else if (/^city\b/i.test(m)) out.push("Choose a city from the list.");
    else if (/^budget\b/i.test(m)) out.push("Enter your budget as a whole number of rupees, or leave it empty.");
    else if (/^name\b/i.test(m)) out.push("Your name is too long (80 characters at most).");
    else if (/^address/i.test(m)) out.push("The address is too long (200 characters at most).");
    else out.push(m);
  }
  return [...new Set(out)];
}
