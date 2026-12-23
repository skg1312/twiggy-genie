import Link from "next/link";
import { isAdmin } from "../src/lib/admin";
import { loadDashboard } from "../src/lib/dashboard-load";
import { currentUser } from "../src/lib/server-session";
import { Dashboard } from "../src/ui/Dashboard";
import { SiteNav } from "../src/ui/SiteNav";

/** What a visitor sees. The slip on the right is a picture of the real thing, with an example order. */
function Landing() {
  return (
      <main>
        <section className="hero">
          <div>
            <h1>Order dinner by saying what you feel like.</h1>
            <p className="hero-lede">Genie knows how you eat and what you are allergic to, shows you the order before anything is placed, and waits for your yes.</p>
            <div className="hero-actions">
              <Link href="/signup" className="btn btn-primary">Create an account</Link>
              <Link href="/login" className="btn">Sign in</Link>
            </div>
          </div>
          <div className="slip-wrap" style={{ position: "static", display: "grid" }} aria-hidden="true">
            <div className="slip">
              <h2 className="slip-title">Your order</h2>
              <p className="slip-from">Sweet Corner 85</p>
              <ul className="slip-lines">
                <li><span className="dot dot-veg" /><span className="qty">1 &times;</span><span className="name">Mysore Masala Dosa (Regular)</span><span className="amt">&#8377;272</span></li>
              </ul>
              <dl className="slip-totals">
                <div className="grand"><dt>Total</dt><dd>&#8377;272</dd></div>
                <div><dt>Arrives in about</dt><dd>17 min</dd></div>
                <div><dt>Deliver to</dt><dd>Bengaluru city centre</dd></div>
              </dl>
              <p className="slip-hint">Genie will show you this summary and wait for your yes before it orders.</p>
            </div>
          </div>
        </section>

        <section className="facts" aria-label="How Genie keeps you safe">
          <div>
            <h2>Allergies are checked by code</h2>
            <p>A dish with something you are allergic to never reaches your cart. The check runs on the server, not in the AI&apos;s head.</p>
          </div>
          <div>
            <h2>Nothing is ordered without your yes</h2>
            <p>An order can only be placed from a summary you have already seen. Above &#8377;2,000, Genie asks you twice.</p>
          </div>
          <div>
            <h2>Restaurant text is just text</h2>
            <p>Instructions hidden in a restaurant&apos;s description are ignored. Only you tell Genie what to do.</p>
          </div>
        </section>

        <section className="devs" aria-label="For developers">
          <h2>Use it from your own assistant</h2>
          <p>Genie is built on an MCP server with thirteen tools, so any MCP client can order too, even for a group. Get a test token, then connect to the endpoint with it as a bearer token.</p>
          <pre><code>{`POST /api/eval/token   {"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
MCP endpoint           /mcp   (Streamable HTTP, Authorization: Bearer <token>)
Tools                  search_restaurants, get_menu, add_to_cart, view_cart,
                       preview_order, place_order, track_order, cancel_order`}</code></pre>
        </section>
      </main>
  );
}

export const dynamic = "force-dynamic";           // the page depends on who is asking

/**
 * The SERVER decides, from the sign-in cookie, before anything is sent. A visitor gets the landing page; a
 * signed-in person gets their dashboard already filled in. There is no swap and no "Loading", because the
 * wrong page is never sent in the first place.
 */
export default async function Home() {
  const user = await currentUser();
  if (!user) {
    return (
      <>
        <SiteNav initial={{ signedIn: false, isAdmin: false }} />
        <Landing />
      </>
    );
  }
  const [admin, data] = await Promise.all([isAdmin(user.id).catch(() => false), loadDashboard(user).catch(() => null)]);
  return (
    <>
      <SiteNav initial={{ signedIn: true, isAdmin: admin }} />
      <Dashboard initial={data ?? undefined} />
    </>
  );
}
