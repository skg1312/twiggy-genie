"use client";

import { useEffect, useState, type FormEvent } from "react";
import { SiteNav } from "../../src/ui/SiteNav";
import { ProfileFields } from "../../src/ui/ProfileFields";
import { useUser } from "../../src/ui/useUser";
import { api, failureMessages, type User } from "../../src/ui/api";
import { checkProfileForm, emptyProfileForm, formFromUser, profilePayload, type ProfileForm } from "../../src/lib/profile-form";

export default function ProfilePage() {
  const { user, loading, setUser } = useUser({ require: true });
  const [form, setForm] = useState<ProfileForm>(emptyProfileForm());
  const [errors, setErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (user) setForm(formFromUser(user)); }, [user]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problems = checkProfileForm(form);
    if (problems.length > 0) { setErrors(problems); setSaved(false); return; }
    setBusy(true); setErrors([]); setSaved(false);
    const r = await api<{ user: User }>("/api/me", { method: "PUT", body: profilePayload(form) });
    setBusy(false);
    if (r.ok) { setUser(r.data.user); setSaved(true); } else setErrors(failureMessages(r.error));
  }

  return (
    <>
      <SiteNav initial={{ signedIn: true, isAdmin: false }} />
      <main className="form-page">
        <h1>Your profile</h1>
        <p className="lede">Genie uses this on every request. Changes apply to your next message.</p>
        {loading || !user ? <p className="lede">Loading</p> : (
          <form className="form" onSubmit={submit} noValidate>
            <p className="form-foot">Signed in as {user.email}</p>
            <ProfileFields value={form} onChange={(f) => { setForm(f); setSaved(false); }} />
            {errors.length > 0 && <div className="errors" role="alert">{errors.map((m) => <p key={m}>{m}</p>)}</div>}
            {saved && <p className="saved" role="status">Saved. Genie will use this from your next message.</p>}
            <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Saving" : "Save changes"}</button>
          </form>
        )}
      </main>
    </>
  );
}
