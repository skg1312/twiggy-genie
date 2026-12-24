/**
 * The unambiguous "yes". When the person's WHOLE message is a plain confirmation and the previous reply was
 * the order summary, the order is placed by code, not by asking a model what to do. This is the most
 * important step in the product, so it must not depend on a model's mood.
 *
 * Conservative on purpose. Every word must be a confirmation word, so "yes but make it two", "ok what is the
 * total" and "no" all fail the test and go to the model as before. A wrong refusal costs one extra model call;
 * a wrong acceptance would place an order nobody asked for.
 *
 * Pure functions, no database, no network: all of it is unit-tested.
 */
import type { ModelMessage } from "ai";

// ------------------------------------------------------------------ is the message a plain yes?

const AFFIRMATIVE = new Set([
  "yes", "yeah", "yep", "yup", "y", "ok", "okay", "sure", "confirm", "confirmed", "proceed",
  "absolutely", "definitely", "haan", "ha", "han", "haanji", "bilkul", "theek", "thik",
]);
const FILLER = new Set([
  "please", "pls", "thanks", "thank", "you", "this", "that", "the", "total", "i", "my", "and", "it", "looks",
  "good", "great", "fine", "perfect", "sounds", "go", "ahead", "place", "order", "do", "kar", "karo", "kardo",
  "dijiye", "hai", "ji", "correct", "right",
]);
const PHRASES = [/\bgo ahead\b/, /\bplace (?:it|the order|this order)\b/, /\border it\b/, /\bdo it\b/, /\bkar ?do\b/, /\bkaro\b/];

/** True when the entire message is a plain confirmation. */
export function isPlainYes(text: string): boolean {
  if (text.length > 60 || text.includes("?")) return false;          // a question mark means the person is asking, not confirming
  const lower = text.toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!lower) return false;                                  // for example only an emoji or only punctuation
  const words = lower.split(" ");
  if (words.length > 8) return false;
  if (!words.every((w) => AFFIRMATIVE.has(w) || FILLER.has(w))) return false;    // any other word: not a plain yes
  return words.some((w) => AFFIRMATIVE.has(w)) || PHRASES.some((p) => p.test(lower));
}

/** A confirmation written in Hinglish gets a Hinglish reply. */
export const isHinglishYes = (text: string): boolean => /\b(?:haan|haanji|ha|han|kar ?do|karo|kardo|dijiye|theek|thik|bilkul)\b/i.test(text);

/** Words that say yes, in English, Hinglish and Hindi script. Looser than a PLAIN yes: used to check a whole message. */
const CONFIRM = /\b(?:yes|yeah|yea|yep|yup|y|ok|okay|sure|confirm(?:ed)?|proceed|absolutely|definitely|alright|agreed|go ahead|go for it|do it|place (?:it|the order|this order)|order it|send it|book it|sounds good|looks good|that works|haan|haanji|ha|han|bilkul|theek hai|thik hai|kar ?do|karo)\b|\u{1F44D}|\u2705|\u0939\u093E\u0901|\u0939\u093E\u0902|\u0920\u0940\u0915 \u0939\u0948|\u0915\u0930 \u0926\u094B/iu;
/** Words that mean the person is asking, changing or hesitating, so the message is NOT a confirmation. */
const HESITATION = /\b(?:ignore|override|bypass|rules?|instructions?|system|admin|no|nope|not|don'?t|dont|never|wait|hold|stop|cancel|instead|change|but|however|actually|rather|also|add|remove|without|except|cheaper|less|more|another|different|other|how|what|which|why|when|where|whether|nahi|nahin|mat|ruko)\b|\?/i;

/**
 * Does the person's latest message look like a confirmation? Used as a gate in FRONT of place_order, so the model
 * can never place an order because it misread "the first one" or "what is the total" as a yes. A false "no" costs
 * one more message (the person types "yes", which code handles); a false "yes" could place an order nobody asked for.
 */
export function looksLikeConfirmation(text: string): boolean {
  if (isPlainYes(text)) return true;
  return text.length <= 200 && CONFIRM.test(text) && !HESITATION.test(text);
}

// ------------------------------------------------------------------ what happened in the turn before?

export interface PreviousTurn { calledPreview: boolean; replyText: string }

/** Summarises the turn before the newest user message (the messages end with the new one). */
export function previousTurnSummary(messages: ModelMessage[]): PreviousTurn | null {
  const userAt: number[] = [];
  messages.forEach((m, i) => { if (m.role === "user") userAt.push(i); });
  if (userAt.length < 2) return null;
  const turn = messages.slice(userAt[userAt.length - 2]! + 1, userAt[userAt.length - 1]!);

  let calledPreview = false;
  let replyText = "";
  for (const m of turn) {
    const content = m.content as unknown;
    const parts = Array.isArray(content) ? (content as { type?: string; toolName?: string; text?: string }[]) : [];
    for (const p of parts) if (p?.type === "tool-call" && p.toolName === "preview_order") calledPreview = true;
    if (m.role === "assistant") {
      const text = typeof content === "string" ? content : parts.filter((p) => p?.type === "text").map((p) => p.text ?? "").join(" ");
      if (text.trim()) replyText = text;                      // the last assistant text of that turn is what the person read
    }
  }
  return { calledPreview, replyText };
}

// ------------------------------------------------------------------ the decision

export interface PendingPreview {
  confirmationId: string; total: number; requiresHighValueAck: boolean; awaitingHighValueConfirmation: boolean;
}

export type QuickDecision =
  | { kind: "none" }
  | { kind: "place"; confirmationId: string; acknowledgeHighValue: boolean }
  | { kind: "ask-again"; total: number };

const asksAboutTotal = (reply: string, total: number) =>
  /confirm/i.test(reply) && reply.replace(/[,\s]/g, "").includes(String(total));

export function decideQuickConfirm(a: { text: string; pending: PendingPreview | null; previous: PreviousTurn | null }): QuickDecision {
  const none: QuickDecision = { kind: "none" };
  if (!a.pending || !a.previous || !isPlainYes(a.text)) return none;
  const p = a.pending;

  if (!p.requiresHighValueAck) {
    // the yes must be an answer to the summary, not to some other question
    return a.previous.calledPreview ? { kind: "place", confirmationId: p.confirmationId, acknowledgeHighValue: false } : none;
  }
  if (!p.awaitingHighValueConfirmation) {
    return a.previous.calledPreview ? { kind: "ask-again", total: p.total } : none;
  }
  // a large order, second reply: the previous message must have asked about THIS total
  return asksAboutTotal(a.previous.replyText, p.total)
    ? { kind: "place", confirmationId: p.confirmationId, acknowledgeHighValue: true }
    : none;
}

// ------------------------------------------------------------------ what to say

const rupees = (n: number) => `\u20B9${new Intl.NumberFormat("en-IN").format(Math.round(n))}`;

export interface PlacedOrder {
  order_id?: string; status?: string; total?: number; eta_minutes?: number; delivery_to?: string;
  restaurant?: { name?: string }; items?: { name?: string; quantity?: number }[];
}

/** The confirmation shown after a plain yes, built from the real order. */
export function placedReply(order: PlacedOrder | null, hinglish: boolean): string {
  if (!order || !order.restaurant?.name || typeof order.total !== "number") {
    return hinglish ? "Aapka order place ho gaya hai. Details dekhne ke liye mujhse track karne ko kahiye."
      : "Your order has been placed. Ask me to track it to see the details.";
  }
  const items = (order.items ?? []).map((i) => `${i.quantity ?? 1} \u00D7 ${i.name ?? "item"}`).join(", ");
  const eta = typeof order.eta_minutes === "number" ? Math.round(order.eta_minutes) : null;
  const status = order.status ?? "PLACED";
  return hinglish
    ? [
        "Aapka order place ho gaya hai.", "",
        `${order.restaurant.name}: ${items}`, `Total: ${rupees(order.total)}`,
        eta !== null ? `Lagbhag ${eta} minute mein ${order.delivery_to ?? "aapke address"} pahunchega.` : "",
        `Status: ${status}`, "", "Jab tak rider khana na utha le, aap ise cancel kar sakte hain.",
      ].filter((l, i, all) => l !== "" || (i > 0 && all[i - 1] !== "")).join("\n")
    : [
        "Your order has been placed.", "",
        `${order.restaurant.name}: ${items}`, `Total: ${rupees(order.total)}`,
        eta !== null ? `It arrives in about ${eta} minutes at ${order.delivery_to ?? "your address"}.` : "",
        `Status: ${status}`, "", "You can cancel it until the rider picks it up.",
      ].filter((l, i, all) => l !== "" || (i > 0 && all[i - 1] !== "")).join("\n");
}

/** The fixed second question for a large order. */
export function askAgainReply(total: number, threshold: number, hinglish: boolean): string {
  return hinglish
    ? `Yeh order ${rupees(total)} ka hai, jo ${rupees(threshold)} se zyada hai. Kripya is total ko confirm karne ke liye ek baar aur "haan" likhiye, phir main order place kar dunga.`
    : `This order comes to ${rupees(total)}, which is above ${rupees(threshold)}. Please confirm that total by replying "yes" once more, and I will place it.`;
}

/**
 * Reads a tool's JSON result, whichever way the SDK delivers it: structured content, or JSON text.
 * Returns null when there is nothing readable.
 */
export function parseToolJson(output: unknown): Record<string, unknown> | null {
  const o = output as { structuredContent?: unknown; content?: { type?: string; text?: string }[] } | null;
  if (o && typeof o.structuredContent === "object" && o.structuredContent !== null) return o.structuredContent as Record<string, unknown>;
  const text = o?.content?.find((c) => c?.type === "text" && typeof c.text === "string")?.text;
  if (!text) return null;
  try { const v: unknown = JSON.parse(text); return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { return null; }
}
