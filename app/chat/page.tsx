import { SiteNav } from "../../src/ui/SiteNav";
import { ChatView } from "../../src/ui/ChatView";

export const metadata = { title: "Chat" };

export default function ChatPage() {
  return (
    <>
      <SiteNav />
      <ChatView />
    </>
  );
}
