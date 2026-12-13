import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { SideChatContext } from "@openducktor/frontend-core/sessions/side-chats";
import type { PropsWithChildren } from "react";
import { OpenSubagentContext } from "./session-child-rows";
import { ChildTabsContext, type SessionChildTabs } from "./session-child-tabs";

export function SessionChildTabsProvider({
  tabs,
  children,
}: PropsWithChildren<{
  tabs: SessionChildTabs;
}>) {
  const { sideChats } = tabs;
  return (
    <ChildTabsContext value={tabs}>
      <OpenSubagentContext value={tabs.open}>
        <SideChatContext value={sideChats}>
          {sideChats.error && (
            <p role="alert" className="shrink-0 px-3 py-1 text-xs text-destructive">
              Could not load side chats. {errorMessage(sideChats.error)}
            </p>
          )}
          {children}
        </SideChatContext>
      </OpenSubagentContext>
    </ChildTabsContext>
  );
}
