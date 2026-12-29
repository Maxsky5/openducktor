import { expect, test } from "bun:test";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import type { WorkspaceSession } from "@openducktor/contracts";
import { sessionWorkFolder } from "@openducktor/frontend-core/workspace-sessions/session-work-folder";
import { renderHook } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { useWorkspaceSessionTerminals } from "./use-workspace-session-terminals";

const workspace = {
  workspaceId: "workspace-1",
  workspaceName: "Repo",
  checkouts: testWorkspaceRecordCheckouts("/repo"),
};

const chat = (overrides: Partial<WorkspaceSession> = {}): WorkspaceSession => ({
  runnerId: TEST_RUNNER_ID,
  id: "chat-1",
  runtimeKind: "opencode",
  externalSessionId: "native-chat-1",
  executionTarget: {
    kind: "local_worktree",
    workingDirectory: "/repo/.worktrees/chat-1",
    branchName: "chat-1",
    worktreeState: "present",
  },
  roleSnapshot: null,
  selectedModel: null,
  targetBranch: null,
  generatedTitle: null,
  manualTitle: "Chat",
  createdAt: 1000,
  updatedAt: 1000,
  archivedAt: null,
  ...overrides,
});

const startBlockedReason = (record: WorkspaceSession): string | null => {
  const subject = { kind: "session" as const, record };
  const view = renderHook(
    () =>
      useWorkspaceSessionTerminals({
        workspace,
        subject,
        runnerId: record.runnerId,
        folder: sessionWorkFolder(subject, "/repo"),
      }),
    { wrapper: QueryProvider },
  );
  try {
    return view.result.current.startBlockedReason;
  } finally {
    view.unmount();
  }
};

test("a chat with a present worktree waits only for terminal discovery", () => {
  expect(startBlockedReason(chat())).toBe("Terminals are loading.");
});

test("an archived chat or a removed chat worktree gives the reason that terminals cannot start", () => {
  expect(startBlockedReason(chat({ archivedAt: 2000 }))).toBe(
    "This session is archived. Restore it to use terminals.",
  );
  expect(
    startBlockedReason(
      chat({
        executionTarget: {
          kind: "local_worktree",
          workingDirectory: "/repo/.worktrees/chat-1",
          branchName: "chat-1",
          worktreeState: "removed",
        },
      }),
    ),
  ).toBe("The worktree of this session was removed. Restore it to create the worktree again.");
});
