"use client";

import { useEffect, useState } from "react";
import { api, type User } from "./api";

/** Who is signed in. With `require`, a signed-out visitor is sent to the sign-in page. */
export function useUser(opts: { require?: boolean } = {}) {
  const [state, setState] = useState<{ user: User | null; loading: boolean; isAdmin: boolean }>({ user: null, loading: true, isAdmin: false });

  useEffect(() => {
    let alive = true;
    (async () => {
      const r = await api<{ user: User; is_admin?: boolean }>("/api/me");
      if (!alive) return;
      if (r.ok) setState({ user: r.data.user, loading: false, isAdmin: r.data.is_admin === true });
      else {
        setState({ user: null, loading: false, isAdmin: false });
        if (opts.require && r.error.status === 401) window.location.replace("/login");
      }
    })();
    return () => { alive = false; };
  }, [opts.require]);

  return { user: state.user, loading: state.loading, isAdmin: state.isAdmin, setUser: (u: User | null) => setState((prev) => ({ ...prev, user: u, loading: false })) };
}
