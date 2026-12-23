import { currentNavInitial } from "../../src/lib/server-session";
import { SiteNav } from "../../src/ui/SiteNav";
import { AdminConsole } from "../../src/ui/AdminConsole";

export const metadata = { title: "Admin", robots: { index: false, follow: false } };   // never listed by search engines

export default async function AdminPage() {
  return (
    <>
      <SiteNav initial={await currentNavInitial()} />
      <AdminConsole />
    </>
  );
}
