"use client";

import type { ReactNode } from "react";
import { Dashboard } from "./Dashboard";
import { useUser } from "./useUser";

/** The home page for a visitor is the landing page; for a signed-in person it is their dashboard. */
export function HomeSwitch({ landing }: { landing: ReactNode }) {
  const { user, loading } = useUser();
  return user && !loading ? <Dashboard /> : <>{landing}</>;
}
