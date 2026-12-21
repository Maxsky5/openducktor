import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import { testWorkspaceRecordCheckout } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { workspaceSessionQueryKeys } from "@openducktor/frontend-core/queries/workspace-sessions";
import { describe, expect, test } from "bun:test";
import { render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { WorkspaceDialogsProvider } from "@/components/layout/workspace-dialogs";
import { WorkspacePreviewTransitionGuardProvider } from "@/components/layout/workspace-preview-transition-guard";
import type { ArchivedSessionRouteState } from "@/features/notifications/archived-session-route-state";
import { QueryProvider } from "@/test-utils/query-provider";
// The provider loads the dialog lazily. A loaded module lets that load end on the fake clock.
import "@/pages/workspace-sessions/workspace-session-history-dialog";

setupTestingLibraryFakeTimers();

describe("WorkspaceDialogsProvider", () => {
  test("opens Archived sessions on the session of a Session archived notification", async () => {
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(workspaceSessionQueryKeys.list("repo", true), [
      {
        runnerId: "runner-1",
        id: "chat-1",
        runtimeKind: "codex",
        externalSessionId: "native-1",
        executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
        roleSnapshot: null,
        selectedModel: null,
        generatedTitle: "Merged chat",
        manualTitle: null,
        targetBranch: null,
        createdAt: 1,
        updatedAt: 1,
        archivedAt: 2,
      },
    ]);
    const state: ArchivedSessionRouteState = {
      archivedSession: {
        workspace: {
          workspaceId: "repo",
          workspaceName: "Repo",
          checkout: testWorkspaceRecordCheckout("/repo"),
        },
        sessionId: "chat-1",
      },
    };
    const view = render(
      <MemoryRouter initialEntries={[{ pathname: "/sessions", state }]}>
        <QueryProvider connection={connection}>
          <WorkspacePreviewTransitionGuardProvider>
            <WorkspaceDialogsProvider>{null}</WorkspaceDialogsProvider>
          </WorkspacePreviewTransitionGuardProvider>
        </QueryProvider>
      </MemoryRouter>,
    );
    try {
      const restore = await view.findByRole(
        "button",
        { name: "Restore Merged chat" },
        { timeout: 800 },
      );
      await waitFor(() => expect(restore.closest("[data-marked]")).not.toBeNull());
    } finally {
      view.unmount();
      await connection.dispose();
    }
  });
});
