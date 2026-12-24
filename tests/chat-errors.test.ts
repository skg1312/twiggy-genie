import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { appOrigin, friendlyChatError } from "../src/lib/chat-errors";

describe("what the person sees when a reply fails", () => {
  test("an overloaded model gets a 'try again' message", () => {
    assert.match(friendlyChatError({ statusCode: 503, message: "high demand" }), /busy.*try again/i);
    assert.match(friendlyChatError(new Error("This model is currently experiencing high demand")), /busy/i);
    assert.match(friendlyChatError(new Error("You exceeded your current quota")), /AI usage limit/i);   // a used-up allowance is a different message from "busy"
  });
  test("a used-up AI allowance is explained plainly, and the cart is reassured", () => {
    const quota = { message: "Failed after 3 attempts", lastError: { message: "You exceeded your current quota", responseBody: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" } };
    const text = friendlyChatError(quota);
    assert.match(text, /AI usage limit/);
    assert.match(text, /cart is unchanged/);
    assert.doesNotMatch(text, /Generate|Failed after|FreeTier/);
  });
  test("anything else gets a calm message that says the cart is unchanged", () => {
    assert.match(friendlyChatError(new Error("connect ECONNREFUSED 10.0.0.5:5432")), /cart is unchanged/);
  });
  test("internal details never reach the person", () => {
    for (const e of [new Error("postgres://user:pw@host/db failed"), new Error("AIzaSyA-secretkeysecretkeysecretkey"), new TypeError("x is undefined at /app/src/lib/genie.ts:99")]) {
      const text = friendlyChatError(e);
      assert.doesNotMatch(text, /postgres|AIza|genie\.ts|undefined|ECONN/);
    }
  });
});

describe("the address Genie uses to call this app's own /mcp", () => {
  test("by default: the origin of the request itself", () => {
    assert.equal(appOrigin("https://twiggy-genie-ruddy.vercel.app/api/chat", undefined), "https://twiggy-genie-ruddy.vercel.app");
    assert.equal(appOrigin("http://localhost:3000/api/chat?x=1", ""), "http://localhost:3000");
  });
  test("APP_URL overrides it when it is a plain origin", () => {
    assert.equal(appOrigin("http://internal:3000/api/chat", "https://shop.example.com"), "https://shop.example.com");
    assert.equal(appOrigin("http://internal:3000/api/chat", "https://shop.example.com/"), "https://shop.example.com");
  });
  test("a malformed or unsafe APP_URL is ignored, never trusted", () => {
    for (const bad of ["not a url", "javascript:alert(1)", "ftp://x.com", "https://user:pw@evil.com", "https://x.com/path", "https://x.com/?q=1"]) {
      assert.equal(appOrigin("https://real.example.com/api/chat", bad), "https://real.example.com", bad);
    }
  });
});

describe("being honest about the cart", () => {
  const tagged = (message: string, toolsRan: boolean) => Object.assign(new Error(message), { toolsRan });
  test("when no tool had run, it says the cart is unchanged", () => {
    assert.match(friendlyChatError(tagged("something broke", false)), /Your cart is unchanged/);
    assert.match(friendlyChatError(tagged("You exceeded your current quota", false)), /Your cart is unchanged/);
  });
  test("when a tool HAD run, it never claims the cart is unchanged, and tells the person to look", () => {
    for (const m of ["something broke", "You exceeded your current quota", "503 high demand", "The operation was aborted due to timeout"]) {
      const t = friendlyChatError(tagged(m, true));
      assert.doesNotMatch(t, /cart is unchanged/i, m);
      assert.match(t, /check your cart/i, m);
    }
  });
  test("an error that carries no information still says the cautious thing only when it must", () => {
    assert.match(friendlyChatError(new Error("something broke")), /Your cart is unchanged/);
    assert.match(friendlyChatError("a string"), /Something went wrong/);
  });
});
