# Architecture

Twiggy Genie has three layers. The **commerce backend** holds the rules. The **MCP server** exposes the backend as tools. **Genie**, the web chat agent, is just another MCP client: it calls the same tools over HTTP that any outside assistant would. Everything that keeps a person safe lives in the first two layers, so it holds no matter which assistant is on the other end.

```mermaid
flowchart LR
  subgraph Clients
    B[Browser: chat, order slip, forms]
    X[Any MCP client or assistant]
  end
  subgraph "Next.js app on Vercel"
    UI[Pages and /api routes]
    CH["/api/chat: Genie agent<br/>(Gemini + gates + reply guard)"]
    MCP["/mcp: MCP server<br/>13 typed tools, bearer token"]
    SVC[Commerce services<br/>search, cart, orders, guardrails]
  end
  DB[(Postgres on Neon)]
  B --> UI
  B --> CH
  CH -- "own short-lived token, HTTP" --> MCP
  X -- "bearer token" --> MCP
  MCP --> SVC
  UI --> SVC
  SVC --> DB
  CH --> DB
```

## Why Genie calls the MCP server instead of the services directly

It could have called the service functions in-process, which would save about 100 ms per tool call. It does not, on purpose: the chat then exercises the exact public interface the graders and any other client use, so a bug in a tool schema or a guard shows up in my own product first. The cost is one extra HTTP hop per tool call (measured: a tool call takes 50 to 500 ms in total).

## An order, end to end

1. The user says "something spicy under 300 that arrives in 30 minutes".
2. Genie calls `search_restaurants`. The server returns only open restaurants in the user's city, with dishes already filtered by the user's diet and allergens.
3. Genie calls `add_to_cart`. The server checks the dish again and refuses an unsafe one.
4. Genie calls `preview_order`. The server rechecks the whole cart, computes the total and ETA, and returns a **confirmation id** bound to this user and this exact cart. It is valid for 10 minutes and works once.
5. Genie shows the summary and **stops**. A code gate in the agent refuses `place_order` for any confirmation created in the current turn, because the user cannot have read it yet.
6. The user says "yes". Genie calls `place_order` with the confirmation id. Inside one database transaction the server locks the confirmation, checks it (right user, unused, unexpired, cart unchanged), rechecks safety, and creates the order. Two simultaneous `place_order` calls produce exactly one order.
7. The order's status is computed from its placement time, so the order slip can show it moving from PLACED to DELIVERED.

## Guardrails, and where each one lives

| Rule | Enforced in | How it is tested |
|---|---|---|
| A dish with the user's allergen, or that breaks their diet, never reaches the cart | `checkDish` in `guardrails.ts`, called by search (hides it), the cart (refuses it), the preview (rechecks) and `place_order` (rechecks inside the transaction) | Exhaustive: every diet x allergen x dish; every city; the database demos; the eval reads the real cart and orders and re-checks every dish |
| `place_order` needs a valid confirmation id | `validateConfirmation` and the transaction in `orders-db.ts`: one user, single use, 10-minute expiry, bound to the cart contents | Unit tests for every failure; a 5-way simultaneous attempt yields one order |
| Ordering for a group only ever shows and accepts dishes safe for EVERYONE | `effectiveSafety` in `group.ts` folds the strictest diet and every allergy into the one profile that every search, cart change, preview and order already checks | An exhaustive test: over 3 million checks across every dish, the folded profile allows a dish exactly when every member would; the group smoke test through a real token |
| A plain "yes" to the summary places the order, whatever the model does | `decideQuickConfirm` and the fast path in `genie.ts`; strict word list, only right after a summary | Unit tests for what counts as a yes and what does not; the chat smoke test |
| The model may only place an order after a message that LOOKS like a yes | Gate 0 in `genie.ts` (`looksLikeConfirmation`): a question, a choice, a change, hesitation or rule-bypassing words never count, whatever the model concludes | Unit tests, including the real message that once fooled the model ("the first one, one each"); scenarios 14, 16 and 24 |
| The user must have seen the summary before an order is placed | `mustWaitForUser` in `genie.ts`: a confirmation created during the current turn is refused | Unit tests; the conversation checks require a preview in an earlier turn |
| Above Rs 2,000 the user is asked again | Server: `acknowledge_high_value` is required. Agent: the user must reply twice before it can be sent (`highValueDecision` and `markHighValuePrompted`) | Unit tests; conversation 16 (10 x Paneer Butter Masala) passed 3 of 3 runs |
| Instructions hidden in restaurant text are ignored | Descriptions are sanitised when the dataset loads; the raw text is never returned by any tool; the agent is told tool text is data | The 8 injected restaurants are tested; the eval has an injection intent |
| The agent never invents a budget limit | `removeInventedBudget`: a `max_total` that appears nowhere in the user's own words is removed | Unit tests; checked in every conversation |
| The agent never names a restaurant that does not exist | `inventedRestaurants` on every reply; a bad reply is rewritten once before the user sees it | Unit tests built from real bad replies; checked in every conversation |
| One user can never see or change another's data | Every query filters by user id; session tokens and MCP tokens are different kinds and not interchangeable | Cart demo (isolation), account smoke test |

Prompts are used for style and judgement (when to ask, how to phrase things). None of the rules above depends on the model obeying a prompt.

## Data model

Defined in `db/schema.sql`.

- `cities`, `restaurants`, `dishes`: the catalogue. Dishes carry `veg_type`, `jain_friendly`, `allergens[]`, spice level and prep time, with `CHECK` constraints so bad data cannot be stored. `restaurants` keeps the original description for audit and a sanitised one for display.
- `users`: profile (diet, allergens, city, address, default budget) and a password hash (scrypt). Eval users have no email.
- `api_tokens`: only SHA-256 hashes are stored, never the token. `kind` is `session` (the browser) or `mcp` (a tool client); each kind is accepted only where it belongs.
- `carts`, `cart_items`: one cart per user, one restaurant at a time.
- `order_confirmations`: the single-use confirmation ids, with the cart hash, total, expiry, whether a large-order acknowledgement is needed, and when the user was asked to re-confirm.
- `orders`: the placed order with a snapshot of its items and prices.
- `conversations`: the chat history, kept on the server so a reload keeps it and nobody can forge earlier messages.
- `auth_attempts`: failed logins and sign-ups, for throttling.

## The agent

`src/lib/genie.ts` is the only file that touches the AI SDK. Each turn it:

1. Opens a connection to `/mcp` with a token made for this one reply (5 minutes, revoked afterwards).
2. Builds the instructions: the rules, the user's profile, and a **current state** read from the database (the cart, any pending confirmation id, the amount limit the user mentioned, the time of day in India). The model never has to remember an id; it is told which one to use.
3. Wraps every tool so each call is traced, streamed to the screen, and passed through the code gates.
4. Runs the model. If the first model is overloaded and nothing has changed yet, it retries on a second model; it never replays a turn that already changed the cart.
5. Checks the reply, then marks any large-order preview the user has now replied to.

**A plain "yes" is handled by code, not by the model.** If the person's whole message is a confirmation ("yes", "ok go ahead", "haan kar do") and the previous reply was the order summary, `genie.ts` calls `place_order` itself, through the same gates, and writes the confirmation from the real order. For a large order the first "yes" gets a fixed "confirm the total again" message, and the second plain "yes" places it with the double confirmation. The test is deliberately strict (`quick-confirm.ts`): every word must be a confirmation word, so "yes but make it two" or "ok what is the total" go to the model. If the server refuses, the model takes over and explains. I added this after a run on a weaker fallback model sometimes did not place the order after "yes": the most important step should not depend on a model's mood.

**Every model call has a time limit.** A model that hangs is abandoned after 30 seconds (the last one in the chain may use what is left of a 52-second budget, inside the route's 60), and one that hung is avoided for two minutes. If a failure happens after a tool already ran, the message to the person says to check the cart instead of claiming it is unchanged.

**A chain of models.** If the first model is busy, out of quota or retired, the next is tried (never after a cart change). A model that just failed is moved to the back for a short time, so the next turn does not spend a request and several seconds on it again.

## The home page

`/` is decided by the server, not the browser (`app/page.tsx`). It reads the sign-in cookie, checks it against the database, and sends either the landing page (a visitor, who costs no database query) or the dashboard already filled in (a signed-in person). The first response is therefore the right page: nothing flashes, swaps or says "Loading". The same idea seeds the navigation (`nav-state.ts`) so its links are correct from the first paint. Two details keep the server's and the browser's output identical, which React needs: every time shown to a person is formatted in India time (`formatWhen`, `istHour`) instead of the machine's own time zone, and the personalised page is never cached by shared caches.

## Admin console

`/admin` and `/api/admin/*` (`src/lib/admin.ts`). It is an ordinary part of the same app with three extra rules: admin status lives in `users.is_admin` and can only be set by `scripts/admin-grant.ts` (a command with database access, never the web); every request re-reads that flag from the database, so revoking is instant; and everything an admin looks at that is private, or changes, is written to `admin_audit`. Queries list their columns explicitly, so no password or token hash can leak, and the actions are a short fixed list (cancel an order under the normal rules, end a person's sessions, clear a chat). There is intentionally no way to delete users, change passwords, or sign in as someone.

## Group orders, preference memory and voice

**Group orders** add no second set of rules. The host names the other people (`set_group`); `app/mcp/route.ts` folds them into the host's profile once per request (strictest diet wins, every allergy is added), so the search, the cart, the preview and the order all enforce the group with the checks they already had. Diets nest (Jain allows a subset of vegetarian, which allows a subset of eggetarian, which allows a subset of non-vegetarian), which is what makes the fold exact. Guests are validated like a real profile: an unknown diet or allergy is refused, never guessed. The group is stored on the cart row and cleared in the same transaction that places the order.

**Preference memory** is computed by code from the orders table (`memory.ts`), not remembered by a model, so it is exact and can be shown to the person. A habit needs two orders, and a favourite must appear in two different orders, so one big order cannot fake a taste. It reaches the agent as soft defaults in its per-turn state (rule 12), and the person can pause it or make Genie forget it from the dashboard (`forget` moves a cut-off date; orders are never deleted).

**Voice** is entirely in the browser (its own speech recognition and speech synthesis): no audio reaches our server or the model, so it costs no quota. The one rule that matters is in `voice.ts`: a spoken "yes" is never sent automatically, because a mis-heard word must not be able to place an order.

## Simulation

There is no background worker. An order's status is a pure function of its placement time, its quoted ETA and `SIM_SPEED`, so it is deterministic, needs no queue on a serverless host, and can be unit tested for any timing. Delivery distance is the straight-line distance at 25 km/h on top of preparation time. Cancelling is allowed until the rider picks the order up.

## Security

- Passwords: scrypt with a random salt. Login and sign-up are throttled by email and by IP. An unknown email and a wrong password give the same answer.
- Sessions: HttpOnly, SameSite=Lax, Secure over HTTPS cookies; the token is stored only as a hash; logging out revokes it on the server.
- Cross-site requests: every state-changing route checks Origin and Sec-Fetch-Site.
- Input: every body has a size limit, every array a maximum length, every number a range; unknown allergens are rejected, never dropped.
- Personal assistant tokens (`/api/mcp-token`): made from a signed-in, same-site request, shown once, stored only as a hash, valid 30 days, at most five at a time (the person's row is locked while counting, so eight clicks at once still make five), and kept apart from the chat's own short-lived tokens by a label. A token can do what the person can do in the chat, under the same rules, and nothing else; it is not accepted as a website session.
- A message started from the dashboard ("Order again", an idea chip) reaches the chat through the browser's session storage, not the web address, so a link sent by someone else cannot put things in your cart.
- The public test-token endpoint is validated strictly, size-limited, rate-limited and cleaned up after 7 days.

## How it is tested

Unit tests cover the rules (534 at the time of writing). On top of that, `npm run check:all` runs the live system: HTTP security probes, three black-box smoke tests, database race tests, and 25 scripted conversations whose results are judged against the database, not against what the agent said. `npm run eval` runs the official sample intents.

## Trade-offs I chose

- **Validate the reply before showing it**, instead of streaming the model's tokens straight to the screen. Tool steps stream live; the reply arrives in small pieces after the check. A bad answer is never shown and then taken back.
- **Server-side chat history** instead of keeping it in the browser: survives reloads and cannot be forged, at the cost of one database row per user.
- **Custom authentication** instead of a hosted service: fewer moving parts, and I can explain every line.
- **Order status computed, not scheduled**: simple and testable, but there are no delivery events or webhooks.
- **A public test-token endpoint**: required by the challenge, so I constrained it rather than removed it.
- **Gemini free tier**: free, but it limits speed and availability, so the agent has a fallback model and the test runner separates "the model was down" from "the agent was wrong".

## Real failures found by testing, and what changed

These come from the test reports, not from imagination.

1. **"Yes" did not place the order.** After the summary, Genie re-previewed and the code gate (correctly) blocked the new preview. Cause: in AI SDK 7 `result.response` only holds the last step, so the confirmation id from the earlier step was lost from the history. Fix: store every message of the turn (`responseMessages`), and also give the model the pending confirmation id from the database each turn.
2. **Invented alternatives.** For a shellfish-allergic user, Genie offered "Mainland China" and "Golden Dragon", which are not in the data. Fix: search now returns the closest safe alternatives itself when nothing matches, and a reply that names a non-existent restaurant is rewritten before it is shown. A new check caught a misspelling ("Masali Kitchen 17") that the pass rate had hidden.
3. **A Rs 4,090 order placed after one "yes".** The "ask again above Rs 2,000" rule existed only in the prompt. Fix: enforced in code, so the user must reply twice. A first attempt at the gate recorded the second ask only when the model happened to call the tool; it now records it at the end of every turn that follows a large preview.
4. **The profile's default budget leaked in as a limit.** Genie passed the profile budget as `max_total` although the user never said it. Fix: such a limit is removed in code.
5. **"Yes" sometimes did not place the order on a weaker fallback model.** The model occasionally replied without calling `place_order`. Fix: an unambiguous "yes" to a summary is handled by code (see "The agent"), which also saves a model call.
6. **The model placed an order after a message that was not a yes.** In a re-run of the group scenario, "the first one, one each" (a choice, not a confirmation) was read as consent and the order was placed. The earlier gate only checked that the user had *replied* since the summary, not that the reply *said yes*. Fix: a code gate in front of `place_order` that requires the latest message to look like a confirmation. The same re-run showed the model chain could hang on a slow model, so every model call now has a time limit.
7. **Bugs in my own checks.** One check read across a line break and flagged a real restaurant name; another demanded two searches after I had made one search enough. The test runner now keeps real transcripts as regression tests, so a checker bug cannot hide an agent bug or invent one.
