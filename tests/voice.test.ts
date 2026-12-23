import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { joinTranscript, recognitionLang, shouldAutoSend, speakable } from "../src/lib/voice";

describe("which language to listen in", () => {
  test("Hindi browsers get Hindi, everyone else Indian English", () => {
    assert.equal(recognitionLang("hi-IN"), "hi-IN");
    assert.equal(recognitionLang("hi"), "hi-IN");
    for (const l of ["en-IN", "en-US", "ta-IN", "fr", "", undefined, null, "hindi-ish", "history"]) assert.equal(recognitionLang(l as string), "en-IN", String(l));
  });
});

describe("putting what was heard into the box", () => {
  test("appended with one space, never doubled", () => {
    assert.equal(joinTranscript("", "a light lunch"), "a light lunch");
    assert.equal(joinTranscript("something spicy", "under 300"), "something spicy under 300");
    assert.equal(joinTranscript("trailing space ", "  more   words "), "trailing space more words");
  });
  test("silence changes nothing", () => { assert.equal(joinTranscript("keep me", "   "), "keep me"); assert.equal(joinTranscript("", ""), ""); });
});

describe("when a spoken message may be sent without a click", () => {
  test("never when the person did not turn it on", () => { assert.equal(shouldAutoSend("a light lunch", false), false); });
  test("when on, an ordinary request is sent", () => { assert.equal(shouldAutoSend("a dessert under 150", true), true); });
  test("a spoken YES is NEVER sent by itself, whatever the setting (a mis-heard word must not place an order)", () => {
    for (const yes of ["yes", "Yes.", "yeah", "ok go ahead", "place it", "haan kar do", "yes please", "confirm", "yes, I confirm the total"]) assert.equal(shouldAutoSend(yes, true), false, yes);
  });
  test("a request that merely contains yes still waits only if it is nothing but a confirmation", () => {
    assert.equal(shouldAutoSend("yes but make it two", true), true);       // not a plain yes: the model reads it, and nothing is placed by code
  });
  test("an empty transcript is never sent", () => { for (const t of ["", "   "]) assert.equal(shouldAutoSend(t, true), false); });
});

describe("making a reply pleasant to hear", () => {
  test("rupees become words, with no symbols or commas", () => {
    assert.equal(speakable("Total \u20B91,272 and Rs 250 and Rs. 40"), "Total 1272 rupees and 250 rupees and 40 rupees");
  });
  test("quantities and times", () => {
    assert.equal(speakable("2 \u00D7 Masala Dosa, about 17 min"), "2 Masala Dosa, about 17 minutes");
    assert.equal(speakable("ready in 1 min"), "ready in 1 minutes");
  });
  test("lists become sentences and markdown marks disappear", () => {
    assert.equal(speakable("Options:\n- Dosa at A 1: Rs 100\n- **Idli** at B 2: Rs 80"), "Options:. Dosa at A 1: 100 rupees. Idli at B 2: 80 rupees");
  });
  test("a very long reply is cut at a sentence", () => {
    const long = "This is a sentence. ".repeat(80);
    const out = speakable(long, 120);
    assert.ok(out.length <= 120, String(out.length));
    assert.ok(out.endsWith("."), out);
  });
  test("short text is untouched, and empty stays empty", () => { assert.equal(speakable("Shall I place this order?"), "Shall I place this order?"); assert.equal(speakable(""), ""); });
  test("it never makes the text longer than the limit even with no sentence ends", () => { assert.ok(speakable("word ".repeat(300), 100).length <= 100); });
});
