import { SessionChildTabsProvider } from "@/features/session-panels/session-child-tabs-provider";
import { ChildSurfaceContext } from "@/features/session-panels/session-child-tabs";

import { memo, type ReactElement } from "react";
import { AgentsPageLayout } from "./agents-page-layout";
import { useAgentsPageShellModel } from "./use-agents-page-shell-model";

export const AgentsPage = memo(function AgentsPage(): ReactElement {
  const shell = useAgentsPageShellModel();

  return (
    <SessionChildTabsProvider tabs={shell.childTabs}>
      <ChildSurfaceContext
        value={{
          openFile: (file) => shell.panels.files.open(file, { focus: false }),
          renderChat: (row) => shell.renderSideChat(row, shell.chatFileLinkOwner),
        }}
      >
        <AgentsPageLayout model={shell} />
      </ChildSurfaceContext>
    </SessionChildTabsProvider>
  );
});
