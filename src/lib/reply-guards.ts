/**
 * Checks on what the agent SAYS: is it in the user's language, and does it name only real restaurants?
 * Pure functions with no dependencies. Used twice: at run time, to catch a bad reply before the user
 * sees it, and in the test conversations, to judge replies.
 */

/** Distinctive Hinglish words that are not English words. */
const HINGLISH_WORDS = [
  "aap", "aapke", "aapki", "aapka", "kya", "kuch", "hai", "hain", "nahi", "nahin", "mein", "yeh", "kijiye", "karein", "karna",
  "chahenge", "chahte", "dikhaun", "achha", "accha", "acha", "badhiya", "maaf", "abhi", "bhi", "lekin", "kaunsa", "inmein", "inme",
  "mil gaye", "ke andar", "mann", "hoon", "raha", "rahi", "jagah", "mangaana", "mangwana", "sirf", "phir", "ya phir", "kaise", "kaun", "dilao",
];
const HINGLISH_RE = new RegExp(`\\b(?:${HINGLISH_WORDS.map((w) => w.replace(/ /g, "\\s+")).join("|")})\\b`, "gi");

/** True when a reply is in Hinglish: at least two DIFFERENT Hinglish words (one stray word is not enough). */
export function looksHinglish(reply: string): boolean {
  const found = new Set((reply.match(HINGLISH_RE) ?? []).map((w) => w.toLowerCase().replace(/\s+/g, " ")));
  return found.size >= 2;
}

const NOT_A_RESTAURANT = new Set(["rs", "eta", "twiggy", "genie", "bengaluru", "mumbai", "delhi", "hyderabad", "chennai", "pune"]);

/**
 * Restaurant names in a reply that are not real. Looks at "at <Name>" and "from <Name>" and compares
 * with the real names. A shortened name is fine ("Sweet Corner" for "Sweet Corner 85").
 */
export function inventedRestaurants(reply: string, known: string[]): string[] {
  const real = known.map((k) => k.toLowerCase());
  const isReal = (words: string[]) => {
    const n = words.join(" ").toLowerCase();
    return real.some((r) => r === n || r.startsWith(n + " "));
  };
  const invented: string[] = [];
  // Words of a name are separated by spaces or tabs only: a restaurant name never continues on the next line.
  for (const m of reply.matchAll(/\b(?:at|from)[ \t]+([A-Z][A-Za-z'&.]*(?:[ \t]+(?:[A-Z][A-Za-z'&.]*|\d{1,3}))*)/g)) {
    const tokens = m[1]!.split(/[ \t]+/);
    const cut = tokens.findIndex((t) => t.toLowerCase() === "rs" || t.toLowerCase() === "rs.");
    const words = cut >= 0 ? tokens.slice(0, cut) : tokens;
    if (words.length < 2 || NOT_A_RESTAURANT.has(words[0]!.toLowerCase())) continue;   // one-word mentions are cities or noise
    // fine if ANY leading run of the words is a real name ("Desi Cafe 55 Price" -> "Desi Cafe 55")
    let ok = false;
    for (let k = words.length; k >= 2 && !ok; k--) ok = isReal(words.slice(0, k));
    if (!ok) invented.push(words.join(" ").replace(/[.,;:]+$/, "").trim());
  }
  return invented;
}

