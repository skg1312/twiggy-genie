import { currentNavInitial } from "../../src/lib/server-session";
import { SiteNav } from "../../src/ui/SiteNav";
import { ChatView } from "../../src/ui/ChatView";

export const metadata = { title: "Chat" };

export default async function ChatPage() {
  return (
    <>
      <SiteNav initial={await currentNavInitial()} />
      <ChatView />
    </>
  );
}
