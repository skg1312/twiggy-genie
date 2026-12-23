"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { SiteNav } from "../../src/ui/SiteNav";
import { api, failureMessages, type User } from "../../src/ui/api";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErrors([]);
    const r = await api<{ user: User }>("/api/auth/login", { method: "POST", body: { email, password } });
    if (r.ok) { window.location.assign("/chat"); return; }
    setBusy(false);
    setErrors(r.error.status === 401 ? ["That email and password do not match."] : [r.error.message]);
  }

  return (
    <>
      <SiteNav initial={{ signedIn: false, isAdmin: false }} />
      <main className="form-page">
        <h1>Sign in</h1>
        <p className="lede">Genie remembers your diet and allergies, so you only say them once.</p>
        <form className="form" onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {errors.length > 0 && <div className="errors" role="alert">{errors.map((m) => <p key={m}>{m}</p>)}</div>}
          <button className="btn btn-primary" type="submit" disabled={busy || !email || !password}>{busy ? "Signing in" : "Sign in"}</button>
          <p className="form-foot">New here? <Link href="/signup">Create an account</Link></p>
        </form>
      </main>
    </>
  );
}
