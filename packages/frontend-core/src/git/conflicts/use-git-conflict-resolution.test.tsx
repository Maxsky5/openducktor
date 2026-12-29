import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import "../../test-support/dom-environment";
import { createAgentMessageSendReceipt } from "../../test-support/agent-message-send-fixture";
import { describe, expect, mock, test } from "bun:test";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import {
  type AgentSessionSummary,
  toAgentSessionSummary,
} from "../../sessions/agent-sessions-store";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { createGitConflictFixture } from "../../test-support/local-changes-fixture";
import { effectiveRepoConfigFixture } from "../../test-support/repo-config-fixture";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import {
  type AgentSessionFixtureOverrides,
  createAgentSessionFixture,
  createSettingsSnapshotFixture,
  createTaskCardFixture,
} from "../../test-support/shared-test-fixtures";
import {
  toConflictResolutionStartRequest,
  useGitConflictResolution,
} from "./use-git-conflict-resolution";
import { GitConflictRequestCancelled } from "./conflict-assistance";
import { SessionStartWorkflowError } from "../../sessions/start/session-start-orchestration";

const buildSession = (
  overrides: AgentSessionFixtureOverrides & { externalSessionId: string; workingDirectory: string },
): AgentSessionSummary => {
  const { externalSessionId, workingDirectory, ...rest } = overrides;
  return toAgentSessionSummary(
    createAgentSessionFixture(
      {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: `external-${externalSessionId}`,
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
        runtimeKind: "opencode",

        status: "idle",
        runtimeStatusMessage: null,
        startedAt: "2026-03-18T10:00:00.000Z",
        workingDirectory,
        historyLoadState: rest.historyLoadState ?? "not_requested",
        selectedModel: rest.selectedModel ?? null,
      },
      rest,
    ),
  );
};

const sessionIdentity = (
  externalSessionId: string,
  workingDirectory = "/repo/worktrees/task-1",
) => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind: "opencode" as const,
  workingDirectory,
  postStartActionError: null,
  postStartMessageReceipt: createAgentMessageSendReceipt({
    runnerId: TEST_RUNNER_ID,
    externalSessionId,
    runtimeKind: "opencode",
    workingDirectory,
  }),
});

const createHarness = (
  startConflictResolutionSession: Parameters<
    typeof useGitConflictResolution
  >[0]["startConflictResolutionSession"],
  readRepoConfig = async (workspaceId: string) => effectiveRepoConfigFixture({ workspaceId }),
) => {
  const connection = createTestClientConnection({
    client: {
      workspaceGetRepoConfig: readRepoConfig,
      workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
    },
  });
  return createHookHarness(
    useGitConflictResolution,
    { workspaceId: "workspace-repo", startConflictResolutionSession },
    {
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
};

describe("useGitConflictResolution", () => {
  test.each([false, true])(
    "a started Builder with a failed message reports no delivery, cancelled=%s",
    async (cancelled) => {
      const error = cancelled
        ? new GitConflictRequestCancelled()
        : new Error("Transport rejected the message");
      const { postStartMessageReceipt: _receipt, ...identity } = sessionIdentity("build-new");
      const started = {
        ...identity,
        postStartActionError: new SessionStartWorkflowError(error),
      };
      const startConflictResolutionSession = mock(async () => started);
      const opened = mock(() => {});
      const harness = createHarness(startConflictResolutionSession);
      try {
        await harness.mount();
        const result = harness.getLatest().handleResolveGitConflict(createGitConflictFixture(), {
          taskId: "task-1",
          task: createTaskCardFixture({ id: "task-1" }),
          builderSessions: [],
          currentViewSession: null,
          onOpenSession: opened,
        });
        if (cancelled) {
          expect(await result).toBe(false);
          expect(opened).not.toHaveBeenCalled();
        } else {
          await expect(result).rejects.toThrow("Transport rejected");
          expect(opened).toHaveBeenCalledTimes(1);
        }
      } finally {
        await harness.unmount();
      }
    },
  );
  test.each([false, true])(
    "reuses a Builder without a model (viewing another worktree %s)",
    async (viewingOther) => {
      const startedId = viewingOther ? "external-build-1" : "build-new";
      const startConflictResolutionSession = mock(async () => sessionIdentity(startedId));
      const harness = createHarness(startConflictResolutionSession);

      try {
        await harness.mount();

        const wrongWorktreeSession = buildSession({
          externalSessionId: "build-other",
          workingDirectory: "/repo/worktrees/other",
        });
        const matchingWorktreeSession = buildSession({
          externalSessionId: "build-1",
          workingDirectory: "/repo/worktrees/task-1",
          selectedModel: null,
        });
        const openedSessions: string[] = [];

        const resolved = await harness
          .getLatest()
          .handleResolveGitConflict(createGitConflictFixture(), {
            taskId: "task-1",
            task: createTaskCardFixture({ id: "task-1", title: "Resolve rebase conflict" }),
            builderSessions: viewingOther
              ? [wrongWorktreeSession, matchingWorktreeSession]
              : [matchingWorktreeSession],
            currentViewSession: viewingOther ? wrongWorktreeSession : null,
            onOpenSession: (session) => {
              openedSessions.push(session.externalSessionId);
            },
          });

        expect(resolved).toEqual(
          expect.objectContaining({ acceptedMessage: expect.objectContaining({ state: "read" }) }),
        );
        expect(startConflictResolutionSession).toHaveBeenCalledWith(
          expect.objectContaining({
            taskId: "task-1",
            role: "build",
            message: expect.any(String),
            existingSessionOptions: [
              expect.objectContaining({
                value: agentSessionIdentityKey(matchingWorktreeSession),
                sourceSession: {
                  runnerId: TEST_RUNNER_ID,
                  externalSessionId: "external-build-1",
                  runtimeKind: "opencode",
                  workingDirectory: "/repo/worktrees/task-1",
                },
              }),
            ],
            initialStartMode: "reuse",
            targetWorkingDirectory: "/repo/worktrees/task-1",
            initialSourceSession: {
              runnerId: TEST_RUNNER_ID,
              externalSessionId: "external-build-1",
              runtimeKind: "opencode",
              workingDirectory: "/repo/worktrees/task-1",
            },
          }),
        );
        expect(openedSessions).toEqual([startedId]);
      } finally {
        await harness.unmount();
      }
    },
  );

  test("passes the conflicted worktree when starting a fresh conflict-resolution session", async () => {
    const startConflictResolutionSession = mock(async () => sessionIdentity("build-new"));
    const harness = createHarness(startConflictResolutionSession);

    try {
      await harness.mount();

      const resolved = await harness
        .getLatest()
        .handleResolveGitConflict(createGitConflictFixture(), {
          taskId: "task-1",
          task: createTaskCardFixture({ id: "task-1", title: "Resolve rebase conflict" }),
          builderSessions: [],
          currentViewSession: null,
          onOpenSession: () => undefined,
        });

      expect(resolved).toEqual(
        expect.objectContaining({ acceptedMessage: expect.objectContaining({ state: "read" }) }),
      );
      expect(startConflictResolutionSession).toHaveBeenCalledWith(
        expect.objectContaining({
          initialStartMode: "fresh",
          targetWorkingDirectory: "/repo/worktrees/task-1",
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("loads prompt overrides with the workspace id", async () => {
    const startConflictResolutionSession = mock(async () => sessionIdentity("build-new"));
    const readRepoConfig = mock(async (workspaceId: string) =>
      effectiveRepoConfigFixture({ workspaceId }),
    );
    const harness = createHarness(startConflictResolutionSession, readRepoConfig);

    try {
      await harness.mount();

      const resolved = await harness
        .getLatest()
        .handleResolveGitConflict(createGitConflictFixture(), {
          taskId: "task-1",
          task: createTaskCardFixture({ id: "task-1", title: "Resolve rebase conflict" }),
          builderSessions: [],
          currentViewSession: null,
          onOpenSession: () => undefined,
        });

      expect(resolved).toEqual(
        expect.objectContaining({ acceptedMessage: expect.objectContaining({ state: "read" }) }),
      );
      expect(readRepoConfig.mock.calls[0]?.[0]).toBe("workspace-repo");
    } finally {
      await harness.unmount();
    }
  });

  test("fails fast when the conflicted working directory is missing", async () => {
    const startConflictResolutionSession = mock(async () => sessionIdentity("build-new"));
    const harness = createHarness(startConflictResolutionSession);

    try {
      await harness.mount();

      await expect(
        harness
          .getLatest()
          .handleResolveGitConflict(createGitConflictFixture({ workingDir: null }), {
            taskId: "task-1",
            task: createTaskCardFixture({ id: "task-1", title: "Resolve rebase conflict" }),
            builderSessions: [],
            currentViewSession: null,
            onOpenSession: () => undefined,
          }),
      ).rejects.toThrow(
        'Cannot resolve a git conflict for task "task-1" because the conflicted working directory is missing.',
      );

      expect(startConflictResolutionSession).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });
});

describe("toConflictResolutionStartRequest", () => {
  const source = {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "builder-1",
    runtimeKind: "opencode" as const,
    workingDirectory: "/repo/worktrees/task-1",
  };

  test("sends the conflict after the Builder starts in the conflict directory", () => {
    const assertBeforeLaunch = () => {};
    expect(
      toConflictResolutionStartRequest({
        taskId: "task-1",
        role: "build",
        launchActionId: "build_rebase_conflict_resolution",
        message: "Resolve the conflict.",
        existingSessionOptions: [],
        initialStartMode: "fresh",
        initialSourceSession: null,
        targetWorkingDirectory: "/repo/worktrees/task-1",
        assertBeforeLaunch,
      }),
    ).toEqual({
      taskId: "task-1",
      role: "build",
      launchActionId: "build_rebase_conflict_resolution",
      postStartAction: "send_message",
      message: "Resolve the conflict.",
      initialStartMode: "fresh",
      targetWorkingDirectory: "/repo/worktrees/task-1",
      initialSourceSession: null,
      assertBeforeLaunch,
    });
  });

  test("keeps the Builders that a reuse can choose", () => {
    const request = toConflictResolutionStartRequest({
      taskId: "task-1",
      role: "build",
      launchActionId: "build_rebase_conflict_resolution",
      message: "Resolve the conflict.",
      existingSessionOptions: [
        {
          value: "builder-1",
          label: "Builder",
          description: "Builder session",
          sourceSession: source,
        },
      ],
      initialStartMode: "reuse",
      initialSourceSession: source,
      targetWorkingDirectory: "/repo/worktrees/task-1",
    });
    expect(request.initialSourceSession).toEqual(source);
    expect(request.existingSessionOptions).toHaveLength(1);
  });
});
