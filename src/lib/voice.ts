/**
 * Voice, as plain functions. The browser does the listening and the speaking (its own speech recognition and
 * speech synthesis: nothing is sent to our server or to a model). These helpers decide what is spoken, what
 * language to listen in, and, most important, when a spoken message may be sent without a click.
 *
 * Safety rule: a spoken "yes" is NEVER sent automatically. A mis-heard word must not be able to place an
 * order, so a confirmation always waits for the person to press Send.
 */
import { isPlainYes } from "./quick-confirm";

/** Listen in Hindi when the browser is set to Hindi, otherwise in Indian English. */
export function recognitionLang(browserLanguage: string | undefined | null): "en-IN" | "hi-IN" {
  return /^hi\b/i.test(browserLanguage ?? "") ? "hi-IN" : "en-IN";
}

/** Adds what was just heard to what is already in the box, with one space between. */
export function joinTranscript(existing: string, heard: string): string {
  const h = heard.replace(/\s+/g, " ").trim();
  if (!h) return existing;
  const e = existing.trimEnd();
  return e ? `${e} ${h}` : h;
}

/**
 * May this spoken message be sent without a click? Only when the person turned "send when I stop" on AND it
 * is not a plain confirmation. A spoken yes always waits for Send.
 */
export function shouldAutoSend(transcript: string, autoSendOn: boolean): boolean {
  const t = transcript.trim();
  return autoSendOn && t.length > 0 && !isPlainYes(t);
}

/** Genie's reply, made pleasant to hear: amounts as words, no symbols, one breath between lines, not too long. */
export function speakable(text: string, maxChars = 600): string {
  let t = text
    .replace(/\u20B9\s?([\d,]+(?:\.\d+)?)/g, (_m, n: string) => `${n.replace(/,/g, "")} rupees`)
    .replace(/\bRs\.?\s?([\d,]+(?:\.\d+)?)/gi, (_m, n: string) => `${n.replace(/,/g, "")} rupees`)
    .replace(/(\d+)\s?\u00D7\s?/g, "$1 ")
    .replace(/\b(\d+)\s?mins?\b/gi, "$1 minutes")
    .replace(/[*_`#>|]/g, "")
    .replace(/^\s*[-\u2022]\s+/gm, "")
    .replace(/\s*\n+\s*/g, ". ")
    .replace(/\.\s*\.+/g, ".")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length > maxChars) {
    const cut = t.slice(0, maxChars);
    const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    t = (stop > maxChars * 0.5 ? cut.slice(0, stop + 1) : cut.replace(/\s+\S*$/, "")).trim();
  }
  return t;
}
