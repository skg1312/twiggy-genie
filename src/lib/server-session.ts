/** Who is signed in, for pages that render on the server. Reads the session cookie and checks it against the database. */
import { cookies } from "next/headers";
import { SESSION_COOKIE } from "./session";
import { findUserByToken, type User } from "./users";
import { isAdmin } from "./admin";

export async function currentUser(): Promise<User | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;                                       // visitors cost no database query
  try { return await findUserByToken(token, "session"); } catch { return null; }
}

export async function currentNavInitial(): Promise<{ signedIn: boolean; isAdmin: boolean }> {
  const user = await currentUser();
  if (!user) return { signedIn: false, isAdmin: false };
  return { signedIn: true, isAdmin: await isAdmin(user.id).catch(() => false) };
}
