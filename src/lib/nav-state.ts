/**
 * What the top navigation should show. The server often KNOWS who is signed in before the browser has asked,
 * and passes that as `initial`, so the links are right from the first paint and never flicker or swap.
 */
export interface NavInitial { signedIn: boolean; isAdmin: boolean }
export type NavView = { kind: "none" } | { kind: "signed-in"; admin: boolean } | { kind: "signed-out" };

export function resolveNav(a: { loading: boolean; signedIn: boolean; isAdmin: boolean; initial?: NavInitial }): NavView {
  if (a.loading) {
    if (!a.initial) return { kind: "none" };                                   // nothing known yet: show no links rather than the wrong ones
    return a.initial.signedIn ? { kind: "signed-in", admin: a.initial.isAdmin } : { kind: "signed-out" };
  }
  return a.signedIn ? { kind: "signed-in", admin: a.isAdmin } : { kind: "signed-out" };    // once the browser has asked, its answer wins
}
