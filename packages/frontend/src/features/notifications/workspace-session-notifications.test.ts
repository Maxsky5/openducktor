import { describe, expect, mock, test } from "bun:test";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { WorkspaceSession } from "@openducktor/contracts";
import { navigateToNotificationTarget } from "./notification-navigation-logic";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";

const ref = {
  workspaceId: "inactive",
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex",
  workingDirectory: "/inactive/worktree",
  externalSessionId: "native",
} as const;
const record = (): WorkspaceSession =>
  workspaceSessionRecord("chat", {
    runnerId: ref.runnerId,
    runtimeKind: ref.runtimeKind,
    externalSessionId: ref.externalSessionId,
    executionTarget: {
      kind: "local_worktree",
      workingDirectory: ref.workingDirectory,
      branchName: "feature/chat",
      worktreeState: "present",
    },
    generatedTitle: null,
  });
describe("Workspace Session notifications", () => {
  test("opens the exact stored workspace session after workspace selection completes", async () => {
    const selection = Promise.withResolvers<void>();
    const loaded = Promise.withResolvers<void>();
    const navigate = mock(() => {});
    const loadTasks = mock(async () => []);
    const { workspaceId, ...session } = ref;
    const opening = navigateToNotificationTarget(
      {
        type: "pending_input",
        workspaceId,
        session,
        inputKind: "question",
        requestId: "answer",
      },
      {
        activeWorkspaceId: "active",
        workspaces: [{ workspaceId }],
        selectWorkspace: () => selection.promise,
        loadTasks,
        loadTaskSessions: async () => [],
        loadWorkspaceSessions: async () => {
          loaded.resolve();
          return [
            { ...record(), id: "wrong-runtime", runtimeKind: "opencode" },
            {
              ...record(),
              id: "wrong-directory",
              executionTarget: { kind: "local_repo_root", workingDirectory: "/elsewhere" },
            },
            record(),
          ];
        },
        navigate,
        reportStale: (message) => {
          throw new Error(message);
        },
        openSettings: () => {},
        openProcesses: () => null,
        openArchivedSession: () => {},
      },
    );
    await loaded.promise;
    expect(navigate).not.toHaveBeenCalled();
    selection.resolve();
    await opening;
    expect(navigate).toHaveBeenCalledWith(
      "/sessions?workspace=inactive&kind=workspace&session=chat&attention=question&attentionId=answer",
      expect.anything(),
    );
    expect(loadTasks).not.toHaveBeenCalled();
  });
});
