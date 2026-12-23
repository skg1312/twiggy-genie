"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { SiteNav } from "../../src/ui/SiteNav";
import { ProfileFields } from "../../src/ui/ProfileFields";
import { api, failureMessages, type User } from "../../src/ui/api";
import { checkProfileForm, emptyProfileForm, profilePayload, type ProfileForm } from "../../src/lib/profile-form";

export default function SignupPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [profile, setProfile] = useState<ProfileForm>(emptyProfileForm());
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problems = checkProfileForm(profile);
    if (password.length < 8) problems.push("Use a password of at least 8 characters.");
    if (problems.length > 0) { setErrors(problems); return; }

    setBusy(true); setErrors([]);
    const r = await api<{ user: User }>("/api/auth/signup", { method: "POST", body: { ...profilePayload(profile), email, password } });
    if (r.ok) { window.location.assign("/chat"); return; }
    setBusy(false);
    setErrors(r.error.status === 429 ? [r.error.message] : failureMessages(r.error));
  }

  return (
    <>
      <SiteNav initial={{ signedIn: false, isAdmin: false }} />
      <main className="form-page">
        <h1>Create your account</h1>
        <p className="lede">Tell Genie how you eat once. It checks every dish against this before it suggests or orders anything.</p>
        <form className="form" onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="password">Password <span className="hint">(at least 8 characters)</span></label>
            <input id="password" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <ProfileFields value={profile} onChange={setProfile} />
          {errors.length > 0 && <div className="errors" role="alert">{errors.map((m) => <p key={m}>{m}</p>)}</div>}
          <button className="btn btn-primary" type="submit" disabled={busy || !email || !password}>{busy ? "Creating your account" : "Create account"}</button>
          <p className="form-foot">Already have an account? <Link href="/login">Sign in</Link></p>
        </form>
      </main>
    </>
  );
}
