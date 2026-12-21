import {
  REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
  settingsSnapshotSchema,
  type WorkspaceSession,
  type WorkspaceSessionSetPullRequestMergeActionInput,
} from "@openducktor/contracts";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { WorkspaceSessionPullRequestMergeChoice } from "./workspace-session-pull-request-merge-choice";

const worktreeSession = (): WorkspaceSession => ({
  runnerId: TEST_RUNNER_ID,
  id: "chat-1",
  runtimeKind: "codex",
  externalSessionId: "native-1",
  executionTarget: {
    kind: "local_worktree",
    workingDirectory: "/repo/worktrees/chat-1",
    branchName: "feature/chat-1",
    worktreeState: "present",
  },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: null,
  manualTitle: "Chat",
  targetBranch: null,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
});

const renderChoice = (
  record: WorkspaceSession,
  { supported = true }: { supported?: boolean } = {},
) => {
  const saved: WorkspaceSessionSetPullRequestMergeActionInput[] = [];
  const client = {
    workspaceGetSettingsSnapshot: async () =>
      settingsSnapshotSchema.parse({
        theme: "light",
        git: { sessionPullRequestMergeAction: "archive" },
      }),
    workspaceSessionSetPullRequestMergeAction: async (
      input: WorkspaceSessionSetPullRequestMergeActionInput,
    ) => {
      saved.push(input);
      return { ...record, pullRequestMergeAction: input.pullRequestMergeAction ?? "keep" };
    },
  };
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      client,
      hasCapability: (capability) =>
        supported || capability !== REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
    }),
  });
  const view = render(
    <QueryProvider connection={connection}>
      <WorkspaceSessionPullRequestMergeChoice workspaceId="A" record={record} />
    </QueryProvider>,
  );
  return { view, saved };
};

describe("WorkspaceSessionPullRequestMergeChoice", () => {
  test("names the global choice and saves a session choice", async () => {
    const { view, saved } = renderChoice(worktreeSession());
    try {
      const trigger = await screen.findByRole("button", {
        name: "When the pull request merges",
      });
      await waitFor(() => expect(trigger.textContent).toContain("Default (Archive session)"));
      await act(async () => {
        fireEvent.click(trigger);
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("option", { name: /^Keep session/ }));
      });
      await waitFor(() =>
        expect(saved).toEqual([
          { workspaceId: "A", sessionId: "chat-1", pullRequestMergeAction: "keep" },
        ]),
      );
    } finally {
      view.unmount();
    }
  });

  test.each([
    ["a host without session pull requests", worktreeSession(), false],
    ["an archived session", { ...worktreeSession(), archivedAt: 2 }, true],
    [
      "a repository root session",
      {
        ...worktreeSession(),
        executionTarget: { kind: "local_repo_root" as const, workingDirectory: "/repo" },
      },
      true,
    ],
  ])("shows no choice for %s", (_name, record, supported) => {
    const { view } = renderChoice(record, { supported });
    try {
      expect(screen.queryByText("When the pull request merges")).toBeNull();
    } finally {
      view.unmount();
    }
  });
});
