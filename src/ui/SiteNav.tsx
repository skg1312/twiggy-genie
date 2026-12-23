"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "./api";
import { useUser } from "./useUser";

export function SiteNav() {
  const { user, loading, isAdmin } = useUser();
  const path = usePathname();

  async function signOut() {
    await api("/api/auth/logout", { method: "POST" });
    window.location.assign("/");
  }

  const current = (href: string) => (path === href ? "page" : undefined);

  return (
    <header className="nav">
      <Link href="/" className="brand"><span className="brand-mark" aria-hidden="true" />Twiggy Genie</Link>
      <nav className="nav-links" aria-label="Main">
        {loading ? null : user ? (
          <>
            <Link href="/" aria-current={current("/")}>Home</Link>
            <Link href="/chat" aria-current={current("/chat")}>Chat</Link>
            <Link href="/profile" aria-current={current("/profile")}>Profile</Link>
            {isAdmin && <Link href="/admin" aria-current={current("/admin")}>Admin</Link>}
            <button type="button" onClick={signOut}>Sign out</button>
          </>
        ) : (
          <>
            <Link href="/login" aria-current={current("/login")}>Sign in</Link>
            <Link href="/signup" className="btn btn-primary" aria-current={current("/signup")}>Create account</Link>
          </>
        )}
      </nav>
    </header>
  );
}
