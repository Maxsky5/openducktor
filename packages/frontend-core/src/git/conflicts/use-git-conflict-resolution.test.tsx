import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { EMPTY_PROMPT_SETTINGS } from "@openducktor/workflows";
import "../../test-support/dom-environment";
import { createAgentMessageSendReceipt } from "../../test-support/agent-message-send-fixture";
import { describe, expect, mock, test } from "bun:test";
import type { GitConflict } from "../contracts";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import {
  type AgentSessionSummary,
  toAgentSessionSummary,
} from "../../sessions/agent-sessions-store";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { IsolatedQueryWrapper } from "../../test-support/isolated-query-wrapper";
import {
  type AgentSessionFixtureOverrides,
  createAgentSessionFixture,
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

type GitConflictOverrides = Partial<GitConflict>;

const createConflict = (overrides: GitConflictOverrides = {}) => ({
  operation: "rebase" as const,
  currentBranch: "feature/task-1",
  targetBranch: "origin/main",
  conflictedFiles: ["src/conflict.ts"],
  output: "CONFLICT (content): Merge conflict in src/conflict.ts",
  workingDir: "/repo/worktrees/task-1",
  ...overrides,
});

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
        postStartActionError: new SessionStartWorkflowError(error, true),
      };
      const startConflictResolutionSession = mock(async () => started);
      const opened = mock(() => {});
      const harness = createHookHarness(
        useGitConflictResolution,
        {
          workspaceId: "workspace-repo",
          startConflictResolutionSession,
          loadPromptSettings: async () => EMPTY_PROMPT_SETTINGS,
        },
        { wrapper: IsolatedQueryWrapper },
      );
      try {
        await harness.mount();
        const result = harness.getLatest().handleResolveGitConflict(createConflict(), {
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
  test("filters reusable Builder sessions to the conflicted worktree", async () => {
    const startConflictResolutionSession = mock(async () =>
      sessionIdentity("external-build-1", "/repo/worktrees/task-1"),
    );
    const harness = createHookHarness(
      useGitConflictResolution,
      {
        workspaceId: "workspace-repo",
        startConflictResolutionSession,
        loadPromptSettings: async () => EMPTY_PROMPT_SETTINGS,
      },
      { wrapper: IsolatedQueryWrapper },
    );

    try {
      await harness.mount();

      const wrongWorktreeSession = buildSession({
        externalSessionId: "build-other",
        workingDirectory: "/repo/worktrees/other",
      });
      const matchingWorktreeSession = buildSession({
        externalSessionId: "build-1",
        workingDirectory: "/repo/worktrees/task-1",
      });
      const openedSessions: string[] = [];

      const resolved = await harness.getLatest().handleResolveGitConflict(createConflict(), {
        taskId: "task-1",
        task: createTaskCardFixture({ id: "task-1", title: "Resolve rebase conflict" }),
        builderSessions: [wrongWorktreeSession, matchingWorktreeSession],
        currentViewSession: wrongWorktreeSession,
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
          initialSourceSession: {
            runnerId: TEST_RUNNER_ID,
            externalSessionId: "external-build-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo/worktrees/task-1",
          },
        }),
      );
      expect(openedSessions).toEqual(["external-build-1"]);
    } finally {
      await harness.unmount();
    }
  });

  test("allows starting a new conflict-resolution session without an existing selected model", async () => {
    const startConflictResolutionSession = mock(async () => sessionIdentity("build-new"));
    const harness = createHookHarness(
      useGitConflictResolution,
      {
        workspaceId: "workspace-repo",
        startConflictResolutionSession,
        loadPromptSettings: async () => EMPTY_PROMPT_SETTINGS,
      },
      { wrapper: IsolatedQueryWrapper },
    );

    try {
      await harness.mount();

      const resolved = await harness.getLatest().handleResolveGitConflict(createConflict(), {
        taskId: "task-1",
        task: createTaskCardFixture({ id: "task-1", title: "Resolve rebase conflict" }),
        builderSessions: [
          buildSession({
            externalSessionId: "build-1",
            workingDirectory: "/repo/worktrees/task-1",
            selectedModel: null,
          }),
        ],
        currentViewSession: null,
        onOpenSession: () => undefined,
      });

      expect(resolved).toEqual(
        expect.objectContaining({ acceptedMessage: expect.objectContaining({ state: "read" }) }),
      );
      expect(startConflictResolutionSession).toHaveBeenCalledWith(
        expect.objectContaining({
          initialStartMode: "reuse",
          initialSourceSession: {
            runnerId: TEST_RUNNER_ID,
            externalSessionId: "external-build-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo/worktrees/task-1",
          },
          targetWorkingDirectory: "/repo/worktrees/task-1",
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("passes the conflicted worktree when starting a fresh conflict-resolution session", async () => {
    const startConflictResolutionSession = mock(async () => sessionIdentity("build-new"));
    const harness = createHookHarness(
      useGitConflictResolution,
      {
        workspaceId: "workspace-repo",
        startConflictResolutionSession,
        loadPromptSettings: async () => EMPTY_PROMPT_SETTINGS,
      },
      { wrapper: IsolatedQueryWrapper },
    );

    try {
      await harness.mount();

      const resolved = await harness.getLatest().handleResolveGitConflict(createConflict(), {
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
    const loadPromptSettings = mock(async () => EMPTY_PROMPT_SETTINGS);
    const harness = createHookHarness(
      useGitConflictResolution,
      {
        workspaceId: "workspace-repo",
        startConflictResolutionSession,
        loadPromptSettings,
      },
      { wrapper: IsolatedQueryWrapper },
    );

    try {
      await harness.mount();

      const resolved = await harness.getLatest().handleResolveGitConflict(createConflict(), {
        taskId: "task-1",
        task: createTaskCardFixture({ id: "task-1", title: "Resolve rebase conflict" }),
        builderSessions: [],
        currentViewSession: null,
        onOpenSession: () => undefined,
      });

      expect(resolved).toEqual(
        expect.objectContaining({ acceptedMessage: expect.objectContaining({ state: "read" }) }),
      );
      expect(loadPromptSettings).toHaveBeenCalledWith("workspace-repo");
    } finally {
      await harness.unmount();
    }
  });

  test("fails fast when the conflicted working directory is missing", async () => {
    const startConflictResolutionSession = mock(async () => sessionIdentity("build-new"));
    const harness = createHookHarness(
      useGitConflictResolution,
      {
        workspaceId: "workspace-repo",
        startConflictResolutionSession,
        loadPromptSettings: async () => EMPTY_PROMPT_SETTINGS,
      },
      { wrapper: IsolatedQueryWrapper },
    );

    try {
      await harness.mount();

      await expect(
        harness.getLatest().handleResolveGitConflict(createConflict({ workingDir: null }), {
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
