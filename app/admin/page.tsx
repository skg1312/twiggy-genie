import { SiteNav } from "../../src/ui/SiteNav";
import { AdminConsole } from "../../src/ui/AdminConsole";

export const metadata = { title: "Admin", robots: { index: false, follow: false } };   // never listed by search engines

export default function AdminPage() {
  return (
    <>
      <SiteNav />
      <AdminConsole />
    </>
  );
}
