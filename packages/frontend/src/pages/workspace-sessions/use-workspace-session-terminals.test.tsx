import { expect, test } from "bun:test";
import { testWorkspaceRecordCheckouts } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { WorkspaceSession } from "@openducktor/contracts";
import {
  workspaceSessionRecord,
  worktreeExecutionTarget,
} from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { sessionWorkFolder } from "@openducktor/frontend-core/workspace-sessions/session-work-folder";
import { renderHook } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { useWorkspaceSessionTerminals } from "./use-workspace-session-terminals";

const workspace = {
  workspaceId: "workspace-1",
  workspaceName: "Repo",
  checkouts: testWorkspaceRecordCheckouts("/repo"),
};

const chat = (overrides: Partial<WorkspaceSession> = {}): WorkspaceSession =>
  workspaceSessionRecord("chat-1", { executionTarget: worktreeExecutionTarget(), ...overrides });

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

test("an archived chat gives the reason that terminals cannot start", () => {
  expect(startBlockedReason(chat({ archivedAt: 2000 }))).toBe(
    "This session is archived. Restore it to use terminals.",
  );
});
