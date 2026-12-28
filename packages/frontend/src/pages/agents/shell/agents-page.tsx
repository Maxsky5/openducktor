import { SessionChildTabsProvider } from "@/features/session-panels/session-child-tabs-provider";
import { ChildSurfaceContext } from "@/features/session-panels/session-child-tabs";

import { memo, type ReactElement, useMemo } from "react";
import { AgentsPageLayout } from "./agents-page-layout";
import { TaskSideChatControllerContext } from "./task-side-chat-controller-context";
import { useAgentsPageShellModel } from "./use-agents-page-shell-model";

export const AgentsPage = memo(function AgentsPage(): ReactElement {
  const shell = useAgentsPageShellModel();
  const { open: openPanelFile } = shell.panels.files;
  const { renderSideChat, chatFileLinkOwner } = shell;
  const childSurfaceValue = useMemo(
    () => ({
      openFile: (file: Parameters<typeof openPanelFile>[0]) =>
        openPanelFile(file, { focus: false }),
      renderChat: (row: Parameters<typeof renderSideChat>[0]) =>
        renderSideChat(row, chatFileLinkOwner),
    }),
    [openPanelFile, renderSideChat, chatFileLinkOwner],
  );

  return (
    <TaskSideChatControllerContext value={shell.sideChatController}>
      <SessionChildTabsProvider tabs={shell.childTabs}>
        <ChildSurfaceContext value={childSurfaceValue}>
          <AgentsPageLayout model={shell} />
        </ChildSurfaceContext>
      </SessionChildTabsProvider>
    </TaskSideChatControllerContext>
  );
});
