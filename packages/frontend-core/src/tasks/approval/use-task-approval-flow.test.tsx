import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckout,
  testRunnerWorkspace,
} from "../../test-support/runner-fixture";
import { createWireTaskCardFixture } from "../../test-support/shared-test-fixtures";
import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import "../../test-support/dom-environment";
import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  type PullRequest,
  type RepositoryGitProviderContext,
  type TaskApprovalContext,
  type TaskApprovalContextLoadResult,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { act } from "react";
import { z } from "zod";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createTextSegment } from "../../drafts/agent-chat-composer-draft";
import {
  type AgentChatDraftSessionIdentity,
  toAgentChatDraftStorageKey,
  writeAgentChatDraftToStorage,
} from "../../drafts/agent-chat-draft-storage";
import type { ClientFeedback, ClientFeedbackOptions } from "../../platform/client-feedback";
import { type ClientStorage, createMemoryClientStorage } from "../../platform/client-storage";
import { enableReactActEnvironment } from "../../test-support/react-act-environment";
import { createHookHarness as createSharedHookHarness } from "../../test-support/react-hook-harness";
import {
  createGitProviderContextFixture,
  createSettingsSnapshotFixture,
  createTaskCardFixture as createSharedTaskCardFixture,
  toWireTaskCard,
} from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import type {
  TaskApprovalApprovalModalModel,
  TaskApprovalCompletionModalModel,
  TaskApprovalMissingWorktreeModalModel,
} from "./task-approval-types";
import { startTaskDialogReads } from "../workflow/task-dialog-reads";
import { useTaskApprovalFlow } from "./use-task-approval-flow";

enableReactActEnvironment();

const createTaskCardFixture = (overrides: Partial<TaskCard> = {}): TaskCard =>
  createSharedTaskCardFixture(
    {
      title: "Task 1",
      updatedAt: "2026-02-22T12:00:00.000Z",
      createdAt: "2026-02-22T12:00:00.000Z",
    },
    overrides,
  );

const defaultTaskApprovalContextGet = async (
  _workspace: import("@openducktor/contracts").WorkspaceRef,
  _taskId: string,
): Promise<TaskApprovalContextLoadResult> => {
  throw new Error("not configured");
};
type TaskDirectMerge = HostClient["taskDirectMerge"];
const defaultTaskDirectMerge: TaskDirectMerge = async () => ({
  outcome: "completed" as const,
  task: toWireTaskCard(createTaskCardFixture({ id: "TASK-1", status: "closed" })),
});
const defaultTaskDirectMergeComplete = async () =>
  toWireTaskCard(createTaskCardFixture({ id: "TASK-1", status: "closed" }));
const defaultTaskPullRequestUpsert = async () => ({
  providerId: "github" as const,
  number: 17,
  url: "https://github.com/openai/openducktor/pull/17",
  state: "open" as const,
  createdAt: "2026-03-12T12:00:00Z",
  updatedAt: "2026-03-12T12:00:00Z",
  lastSyncedAt: undefined,
  mergedAt: undefined,
  closedAt: undefined,
});
type GitPushBranch = HostClient["gitPushBranch"];
const defaultGitPushBranch: GitPushBranch = async () => ({
  outcome: "pushed" as const,
  remote: "origin",
  branch: "main",
  output: "",
});
const defaultGitAbortConflict: HostClient["gitAbortConflict"] = async () => ({ output: "" });
const defaultCloseTask = async (taskId: string, _options: { removeWorktree: boolean }) =>
  createWireTaskCardFixture({ id: taskId, status: "closed" });
const defaultOpenResetImplementation = (_taskId: string) => true;
const createDefaultAgentSessions = (): Awaited<ReturnType<HostClient["agentSessionsList"]>> => [
  {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "builder-session-old",
    role: "build",
    runtimeKind: "opencode",
    workingDirectory: "/repo",
    startedAt: "2026-03-12T11:59:00Z",
    selectedModel: null,
  },
  {
    runnerId: TEST_RUNNER_ID,
    externalSessionId: "builder-session",
    role: "build",
    runtimeKind: "opencode",
    workingDirectory: "/repo",
    startedAt: "2026-03-12T12:00:00Z",
    selectedModel: null,
  },
];
const defaultAgentSessionsList: HostClient["agentSessionsList"] = async () =>
  createDefaultAgentSessions();
const defaultAgentSessionsListForTasks: HostClient["agentSessionsListForTasks"] = async () => [
  { taskId: "TASK-1", agentSessions: createDefaultAgentSessions() },
];

const taskApprovalContextGetMock = mock(defaultTaskApprovalContextGet);
const taskDirectMergeMock = mock(defaultTaskDirectMerge);
const taskDirectMergeCompleteMock = mock(defaultTaskDirectMergeComplete);
const taskPullRequestUpsertMock = mock(defaultTaskPullRequestUpsert);
const gitPushBranchMock = mock(defaultGitPushBranch);
const gitAbortConflictMock = mock(defaultGitAbortConflict);
const closeTaskMock = mock(defaultCloseTask);
const openResetImplementationMock = mock(defaultOpenResetImplementation);
const agentSessionsListMock = mock(defaultAgentSessionsList);
const agentSessionsListForTasksMock = mock(defaultAgentSessionsListForTasks);
type ToastAction = { label: string; onClick: () => void };
type ToastOptions = ClientFeedbackOptions & { action?: ToastAction };
const toastLoadingMock = mock(() => "toast-id");
const toastSuccessMock = mock((_message: string, _options?: ToastOptions) => "success-toast-id");
const toastErrorMock = mock((_message: string, _options?: ToastOptions) => "error-toast-id");
const toastInfoMock = mock((_message: string, _options?: ToastOptions) => "info-toast-id");
const toastWarningMock = mock((_message: string, _options?: ToastOptions) => "warning-toast-id");

// The connection feedback, recorded as the desktop toasts that show it.
const testFeedback: ClientFeedback = {
  show: (kind, message, options) => {
    const toastMock = {
      success: toastSuccessMock,
      error: toastErrorMock,
      info: toastInfoMock,
      warning: toastWarningMock,
    }[kind];
    toastMock(message, options);
  },
  dismiss: () => {},
};

// The desktop toasts that the desktop controller shows for these callbacks.
const showPullRequestCreated = (pullRequest: PullRequest): void => {
  toastSuccessMock("Pull request created", {
    description: `PR #${pullRequest.number}`,
    action: { label: "Open", onClick: () => {} },
  });
};
const showGitProviderContextLoadFailure = (description: string, retry: () => void): void => {
  toastErrorMock("Failed to load Git provider context", {
    description,
    action: { label: "Retry", onClick: retry },
  });
};

const writeTestDraft = (
  storage: ClientStorage,
  identity: AgentChatDraftSessionIdentity,
  text: string,
): void => {
  writeAgentChatDraftToStorage({
    storage,
    identity,
    taskId: "TASK-1",
    draft: { segments: [createTextSegment(text, "text-1")], attachments: [] },
    updatedAt: "2026-07-08T10:00:00.000Z",
  });
};

const createDraftIdentity = (externalSessionId: string): AgentChatDraftSessionIdentity => ({
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-repo",
  externalSessionId,
  runtimeKind: "opencode",
  workingDirectory: "/repo",
});

// Host commands for the connection of the next mounted harness.
let hostClientFakes: Partial<HostClient> = {};

const registerDependencySpies = (): void => {
  hostClientFakes = {
    taskApprovalContextGet: taskApprovalContextGetMock,
    taskDirectMerge: taskDirectMergeMock,
    taskDirectMergeComplete: taskDirectMergeCompleteMock,
    taskPullRequestUpsert: taskPullRequestUpsertMock,
    gitPushBranch: gitPushBranchMock,
    gitAbortConflict: gitAbortConflictMock,
    agentSessionsList: agentSessionsListMock,
    agentSessionsListForTasks: agentSessionsListForTasksMock,
    workflowArtifactGet: async () => ({ markdown: "", updatedAt: null }),
    workspaceGetRepoConfig: async () => ({
      workspaceId: "workspace-repo",
      blockedSharedSettings: null,
      workspaceName: "Repo",
      checkout: { runnerId: TEST_RUNNER_ID, repoPath: "/repo" },
      branchPrefix: "odt/",
      defaultTargetBranch: { remote: "origin", branch: "main" },
      git: {},
      hooks: { beforeWorktreeRemoval: [] },
      actions: { items: [], defaultActionId: null },
      promptOverrides: {},
      promptAppends: {},
      worktreeCopyPaths: [],
      agentStudioState: { openTaskIds: [] },
      agentDefaults: {},
    }),
    workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
    taskMergeStatusGet: async (scope) => ({ ...scope, tasks: [], autoCloseFailures: [] }),
  };
};

let latestHarnessValue: ReturnType<typeof useTaskApprovalFlow> | null = null;

const mountApprovalHarness = async (
  Harness: () => ReactElement | null,
  options: { storage?: ClientStorage } = {},
) => {
  const connection = createTestClientConnection({
    client: hostClientFakes,
    storage: options.storage ?? createMemoryClientStorage(),
    feedback: testFeedback,
  });
  const harness = createSharedHookHarness(Harness, undefined, {
    wrapper: ({ children }) => (
      <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
    ),
  });
  await harness.mount();
  return { ...harness, connection };
};

const waitForTaskApprovalModalLoaded = async (): Promise<void> => {
  await waitFor(() => {
    expect(latestHarnessValue?.taskApprovalModal).toBeTruthy();
    if (latestHarnessValue?.taskApprovalModal?.stage === "approval") {
      expect(latestHarnessValue.taskApprovalModal.isLoading).toBe(false);
    }
    // The cleanup choice starts from the settings, which load with the modal.
    expect(latestHarnessValue?.taskApprovalModal?.removeWorktree).not.toBeNull();
  });
};

const waitForTaskApprovalModalClosed = async (): Promise<void> => {
  await waitFor(() => {
    expect(latestHarnessValue?.taskApprovalModal).toBeNull();
  });
};

const createTaskApprovalContextFixture = (
  overrides: Partial<TaskApprovalContext> = {},
): TaskApprovalContext => {
  const result: TaskApprovalContext = {
    taskId: "TASK-1",
    taskStatus: "human_review",
    workingDirectory: "/repo/.worktrees/task-1",
    sourceBranch: "odt/TASK-1",
    targetBranch: { remote: "origin", branch: "main" },
    publishTarget: { remote: "origin", branch: "main" },
    defaultMergeMethod: "merge_commit",
    hasUncommittedChanges: false,
    uncommittedFileCount: 0,
    pullRequest: undefined,
    directMerge: undefined,
    suggestedSquashCommitMessage: undefined,
    ...overrides,
  };
  if (overrides.directMerge?.targetBranch.remote)
    result.publicationPreview = {
      sourceOid: "a".repeat(40),
      remote: overrides.directMerge.targetBranch.remote,
      targetRef: `refs/heads/${overrides.directMerge.targetBranch.branch}`,
      destinations: [{ identity: "destination", label: "/reviewed.git" }],
    };
  return result;
};

const createReadyTaskApprovalContextResult = (
  overrides: Partial<TaskApprovalContext> = {},
): TaskApprovalContextLoadResult => ({
  outcome: "ready",
  approvalContext: createTaskApprovalContextFixture(overrides),
});

const createMissingWorktreeApprovalContextResult = (
  overrides: Partial<Extract<TaskApprovalContextLoadResult, { outcome: "missing_worktree" }>> = {},
): TaskApprovalContextLoadResult => ({
  outcome: "missing_worktree",
  taskId: "TASK-1",
  taskStatus: "human_review",
  ...overrides,
});

const createConflictDirectMergeResult = (
  overrides: { currentBranch?: string; workingDir?: string } = {},
): Awaited<ReturnType<TaskDirectMerge>> => {
  const conflict: Extract<
    Awaited<ReturnType<TaskDirectMerge>>,
    { outcome: "conflicts" }
  >["conflict"] = {
    operation: "direct_merge_merge_commit",
    targetBranch: "main",
    conflictedFiles: ["src/app.ts"],
    output: "conflict output",
  };
  if (overrides.currentBranch) {
    conflict.currentBranch = overrides.currentBranch;
  }
  if (overrides.workingDir) {
    conflict.workingDir = overrides.workingDir;
  }
  return { outcome: "conflicts", conflict };
};

const createUseTaskApprovalFlowArgs = (
  overrides: Partial<Parameters<typeof useTaskApprovalFlow>[0]>,
): Parameters<typeof useTaskApprovalFlow>[0] => ({
  activeWorkspace: {
    workspaceId: "workspace-repo",
    workspaceName: "Repo",
    checkout: testWorkspaceRecordCheckout("/repo"),
  },
  tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
  gitProviderContext: null,
  gitProviderContextError: null,
  loadGitProviderContext: async () => null,
  requestPullRequestGeneration: async () => undefined,
  closeTask: closeTaskMock,
  openResetImplementation: openResetImplementationMock,
  showPullRequestCreated,
  showGitProviderContextLoadFailure,
  ...overrides,
});

const mountApprovalFlow = (getArgs: () => Parameters<typeof useTaskApprovalFlow>[0]) =>
  mountApprovalHarness(() => {
    latestHarnessValue = useTaskApprovalFlow(getArgs());
    return null;
  });

const createWorkspace = (suffix: "a" | "b") => ({
  workspaceId: `workspace-${suffix}`,
  workspaceName: `Repository ${suffix.toUpperCase()}`,
  checkout: testWorkspaceRecordCheckout(`/repo-${suffix}`),
});

const expectApprovalModal = (): TaskApprovalApprovalModalModel => {
  const modal = latestHarnessValue?.taskApprovalModal;
  expect(modal?.stage).toBe("approval");
  if (modal?.stage !== "approval") {
    throw new Error("Expected approval modal");
  }
  return modal;
};

const expectCompletionModal = (): TaskApprovalCompletionModalModel => {
  const modal = latestHarnessValue?.taskApprovalModal;
  expect(modal?.stage).toBe("complete_direct_merge");
  if (modal?.stage !== "complete_direct_merge") {
    throw new Error("Expected direct-merge completion modal");
  }
  return modal;
};

const expectMissingWorktreeModal = (): TaskApprovalMissingWorktreeModalModel => {
  const modal = latestHarnessValue?.taskApprovalModal;
  expect(modal?.stage).toBe("missing_worktree");
  if (modal?.stage !== "missing_worktree") {
    throw new Error("Expected missing-builder-worktree modal");
  }
  return modal;
};

const toastActionSchema = z.object({
  label: z.string(),
  onClick: z.function(),
});

const latestToastAction = () =>
  toastActionSchema.parse(toastErrorMock.mock.calls.at(-1)?.[1]?.action);

describe("useTaskApprovalFlow", () => {
  beforeEach(() => {
    registerDependencySpies();
    latestHarnessValue = null;
    toastLoadingMock.mockClear();
    toastSuccessMock.mockClear();
    toastErrorMock.mockClear();
    toastInfoMock.mockClear();
    toastWarningMock.mockClear();
    taskApprovalContextGetMock.mockClear();
    taskApprovalContextGetMock.mockImplementation(defaultTaskApprovalContextGet);
    taskDirectMergeMock.mockClear();
    taskDirectMergeMock.mockImplementation(defaultTaskDirectMerge);
    taskDirectMergeCompleteMock.mockClear();
    taskDirectMergeCompleteMock.mockImplementation(defaultTaskDirectMergeComplete);
    taskPullRequestUpsertMock.mockClear();
    taskPullRequestUpsertMock.mockImplementation(defaultTaskPullRequestUpsert);
    gitPushBranchMock.mockClear();
    gitPushBranchMock.mockImplementation(defaultGitPushBranch);
    gitAbortConflictMock.mockClear();
    gitAbortConflictMock.mockImplementation(defaultGitAbortConflict);
    closeTaskMock.mockClear();
    closeTaskMock.mockImplementation(defaultCloseTask);
    openResetImplementationMock.mockClear();
    openResetImplementationMock.mockImplementation(defaultOpenResetImplementation);
    agentSessionsListMock.mockClear();
    agentSessionsListMock.mockImplementation(defaultAgentSessionsList);
    agentSessionsListForTasksMock.mockClear();
    agentSessionsListForTasksMock.mockImplementation(defaultAgentSessionsListForTasks);
  });

  test("opens while provider context loads and then selects Pull Request mode", async () => {
    const pendingProviderContext = Promise.withResolvers<RepositoryGitProviderContext>();
    const pendingApprovalContext = Promise.withResolvers<TaskApprovalContextLoadResult>();
    let gitProviderContext: RepositoryGitProviderContext | undefined;
    taskApprovalContextGetMock.mockImplementationOnce(async () => pendingApprovalContext.promise);

    const harness = await mountApprovalFlow(() =>
      createUseTaskApprovalFlowArgs({
        gitProviderContext,
        loadGitProviderContext: async () => pendingProviderContext.promise,
      }),
    );

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
    });

    expect(latestHarnessValue?.taskApprovalModal?.open).toBe(true);
    expect(expectApprovalModal().isLoading).toBe(true);
    expect(expectApprovalModal().mode).toBe("direct_merge");
    expect(taskApprovalContextGetMock).not.toHaveBeenCalled();

    gitProviderContext = createGitProviderContextFixture();
    pendingProviderContext.resolve(gitProviderContext);
    await harness.update(undefined);
    await act(async () => {
      await pendingProviderContext.promise;
      await Promise.resolve();
    });

    expect(taskApprovalContextGetMock).toHaveBeenCalledWith(
      { workspaceId: "workspace-repo" },
      "TASK-1",
    );
    expect(expectApprovalModal().isLoading).toBe(true);
    expect(expectApprovalModal().mode).toBe("pull_request");

    pendingApprovalContext.resolve(createReadyTaskApprovalContextResult());
    await act(async () => {
      await pendingApprovalContext.promise;
      await Promise.resolve();
    });

    expect(expectApprovalModal().isLoading).toBe(false);
    expect(expectApprovalModal().mode).toBe("pull_request");

    await act(async () => {
      await harness.unmount();
    });
  });

  test("discards a pending provider context after switching repositories", async () => {
    const pendingProviderContext = Promise.withResolvers<RepositoryGitProviderContext>();
    let activeWorkspace = createWorkspace("a");
    const harness = await mountApprovalFlow(() =>
      createUseTaskApprovalFlowArgs({
        activeWorkspace,
        loadGitProviderContext: async () => pendingProviderContext.promise,
      }),
    );
    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
    });

    activeWorkspace = createWorkspace("b");
    await harness.update(undefined);
    pendingProviderContext.resolve(createGitProviderContextFixture());
    await act(async () => {
      await pendingProviderContext.promise;
      await Promise.resolve();
    });

    expect(latestHarnessValue?.taskApprovalModal).toBeNull();
    expect(taskApprovalContextGetMock).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("closes approval when switching repositories during the approval-context read", async () => {
    const pendingApprovalContext = Promise.withResolvers<TaskApprovalContextLoadResult>();
    taskApprovalContextGetMock.mockImplementationOnce(async () => pendingApprovalContext.promise);
    let activeWorkspace = createWorkspace("a");
    const harness = await mountApprovalFlow(() =>
      createUseTaskApprovalFlowArgs({
        activeWorkspace,
        loadGitProviderContext: async () => createGitProviderContextFixture(),
      }),
    );
    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    expect(expectApprovalModal().isLoading).toBe(true);

    activeWorkspace = createWorkspace("b");
    await harness.update(undefined);
    expect(latestHarnessValue?.taskApprovalModal).toBeNull();

    pendingApprovalContext.resolve(createReadyTaskApprovalContextResult());
    await act(async () => {
      await pendingApprovalContext.promise;
      await Promise.resolve();
    });
    expect(latestHarnessValue?.taskApprovalModal).toBeNull();

    await harness.unmount();
  });

  test("does not submit stale approval state after switching repositories", async () => {
    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());
    let activeWorkspace = createWorkspace("a");
    const harness = await mountApprovalFlow(() =>
      createUseTaskApprovalFlowArgs({ activeWorkspace }),
    );
    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();
    const staleConfirm = expectApprovalModal().onConfirm;

    activeWorkspace = createWorkspace("b");
    await harness.update(undefined);
    await act(async () => {
      staleConfirm();
      await Promise.resolve();
    });

    expect(taskDirectMergeMock).not.toHaveBeenCalled();
    expect(taskPullRequestUpsertMock).not.toHaveBeenCalled();
    expect(latestHarnessValue?.taskApprovalModal).toBeNull();

    await harness.unmount();
  });

  test("opens Direct Merge after a provider read error and retries the full approval open", async () => {
    let gitProviderContext: RepositoryGitProviderContext | undefined;
    const loadGitProviderContext = mock(async (): Promise<RepositoryGitProviderContext> => {
      throw new Error("provider context read failed");
    });
    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());

    const harness = await mountApprovalFlow(() =>
      createUseTaskApprovalFlowArgs({ gitProviderContext, loadGitProviderContext }),
    );

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });

    await waitForTaskApprovalModalLoaded();
    expect(expectApprovalModal().mode).toBe("direct_merge");
    expect(taskApprovalContextGetMock).toHaveBeenCalledTimes(1);
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Failed to load Git provider context",
      expect.objectContaining({
        description: "provider context read failed",
        action: expect.objectContaining({ label: "Retry" }),
      }),
    );
    const retryAction = latestToastAction();

    gitProviderContext = createGitProviderContextFixture();
    loadGitProviderContext.mockImplementationOnce(async () => gitProviderContext ?? null);
    await harness.update(undefined);
    await act(async () => {
      retryAction.onClick();
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    expect(loadGitProviderContext).toHaveBeenCalledTimes(2);
    expect(expectApprovalModal().mode).toBe("pull_request");

    await act(async () => {
      await harness.unmount();
    });
  });

  test("opens an explicit Direct Merge approval when the provider context read fails", async () => {
    const loadGitProviderContext = mock(async (): Promise<RepositoryGitProviderContext> => {
      throw new Error("provider context read failed");
    });
    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());
    const harness = await mountApprovalFlow(() =>
      createUseTaskApprovalFlowArgs({ loadGitProviderContext }),
    );

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1", { mode: "direct_merge" });
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    expect(loadGitProviderContext).not.toHaveBeenCalled();
    expect(expectApprovalModal().mode).toBe("direct_merge");
    expect(toastErrorMock).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("ignores a provider-read Retry action after switching repositories", async () => {
    const loadGitProviderContext = mock(async (): Promise<RepositoryGitProviderContext> => {
      throw new Error("provider context read failed");
    });
    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());
    let activeWorkspace = createWorkspace("a");
    const harness = await mountApprovalFlow(() =>
      createUseTaskApprovalFlowArgs({ activeWorkspace, loadGitProviderContext }),
    );
    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    const retryAction = latestToastAction();

    activeWorkspace = createWorkspace("b");
    await harness.update(undefined);
    loadGitProviderContext.mockImplementationOnce(async () => createGitProviderContextFixture());

    await act(async () => {
      retryAction.onClick();
      await Promise.resolve();
    });

    expect(loadGitProviderContext).toHaveBeenCalledTimes(1);
    expect(latestHarnessValue?.taskApprovalModal).toBeNull();

    await harness.unmount();
  });

  test("opens immediately in loading state and does not fetch the settings snapshot", async () => {
    const pendingApprovalContext = Promise.withResolvers<TaskApprovalContextLoadResult>();
    taskApprovalContextGetMock.mockImplementationOnce(async () => pendingApprovalContext.promise);

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [
            createTaskCardFixture({
              id: "TASK-1",
              title: "Ship approval flow",
              description: "Task description",
            }),
          ],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
    });

    expect(taskApprovalContextGetMock).toHaveBeenCalledWith(
      { workspaceId: "workspace-repo" },
      "TASK-1",
    );
    expect(latestHarnessValue?.taskApprovalModal?.open).toBe(true);
    expect(expectApprovalModal().isLoading).toBe(true);
    expect(expectApprovalModal().mergeMethod).toBe("merge_commit");

    pendingApprovalContext.resolve(
      createReadyTaskApprovalContextResult({
        defaultMergeMethod: "squash",
        hasUncommittedChanges: true,
        uncommittedFileCount: 2,
        suggestedSquashCommitMessage: "feat: builder change",
      }),
    );

    await act(async () => {
      await pendingApprovalContext.promise;
      await Promise.resolve();
    });

    expect(expectApprovalModal().isLoading).toBe(false);
    expect(expectApprovalModal().mergeMethod).toBe("squash");
    expect(expectApprovalModal().squashCommitMessage).toBe("feat: builder change");
    expect(expectApprovalModal().hasUncommittedChanges).toBe(true);
    expect(expectApprovalModal().uncommittedFileCount).toBe(2);

    await act(async () => {
      await harness.unmount();
    });
  });

  test("opens with its content after early reads, and reads again on the next opening", async () => {
    const task = createTaskCardFixture({ id: "TASK-1", title: "Task", status: "human_review" });
    const gitProviderContext = createGitProviderContextFixture();
    const loadGitProviderContext = mock(async () => gitProviderContext);
    taskApprovalContextGetMock.mockResolvedValue(
      createReadyTaskApprovalContextResult({
        hasUncommittedChanges: true,
        uncommittedFileCount: 2,
      }),
    );
    const activeWorkspace = createWorkspace("a");
    const phases: (boolean | null)[] = [];
    const harness = await mountApprovalHarness(() => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace,
          gitProviderContext,
          loadGitProviderContext,
          tasks: [task],
        }),
      );
      const modal = latestHarnessValue.taskApprovalModal;
      phases.push(modal?.stage === "approval" ? modal.isLoading : null);
      return null;
    });
    await act(async () => {
      startTaskDialogReads(harness.connection.queryClient, activeWorkspace, task, {
        kind: "workflow",
        action: "human_approve",
      });
    });
    expect(taskApprovalContextGetMock).toHaveBeenCalledTimes(1);
    expect(loadGitProviderContext).not.toHaveBeenCalled();

    await act(async () => latestHarnessValue?.openTaskApproval("TASK-1"));
    expect(phases).toContain(false);
    expect(phases).not.toContain(true);
    expect(expectApprovalModal().mode).toBe("pull_request");
    expect(expectApprovalModal().uncommittedFileCount).toBe(2);
    expect(taskApprovalContextGetMock).toHaveBeenCalledTimes(1);
    expect(loadGitProviderContext).toHaveBeenCalledTimes(1);

    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());
    await act(async () => latestHarnessValue?.taskApprovalModal?.onOpenChange(false));
    await act(async () => latestHarnessValue?.openTaskApproval("TASK-1"));
    await waitForTaskApprovalModalLoaded();
    expect(taskApprovalContextGetMock).toHaveBeenCalledTimes(2);
    expect(expectApprovalModal().uncommittedFileCount).toBe(0);
    await act(async () => harness.unmount());
  });

  test("shares an early read that ends while the approval opens, for one opening", async () => {
    const task = createTaskCardFixture({ id: "TASK-1", title: "Task", status: "human_review" });
    const activeWorkspace = createWorkspace("a");
    const context = Promise.withResolvers<TaskApprovalContextLoadResult>();
    const provider = Promise.withResolvers<null>();
    taskApprovalContextGetMock.mockImplementation(() => context.promise);
    const args = createUseTaskApprovalFlowArgs({
      activeWorkspace,
      loadGitProviderContext: () => provider.promise,
      tasks: [task],
    });
    const harness = await mountApprovalFlow(() => args);
    await act(async () => {
      startTaskDialogReads(harness.connection.queryClient, activeWorkspace, task, {
        kind: "workflow",
        action: "human_approve",
      });
    });
    await act(async () => latestHarnessValue?.openTaskApproval("TASK-1"));
    expect(expectApprovalModal().isLoading).toBe(true);
    await act(async () => context.resolve(createReadyTaskApprovalContextResult()));
    await act(async () => provider.resolve(null));
    await waitForTaskApprovalModalLoaded();
    expect(taskApprovalContextGetMock).toHaveBeenCalledTimes(1);

    await act(async () => latestHarnessValue?.taskApprovalModal?.onOpenChange(false));
    await act(async () => latestHarnessValue?.openTaskApproval("TASK-1"));
    await waitForTaskApprovalModalLoaded();
    expect(taskApprovalContextGetMock).toHaveBeenCalledTimes(2);
    await act(async () => harness.unmount());
  });

  test("shows a failed provider read of an opening after early reads", async () => {
    const task = createTaskCardFixture({ id: "TASK-1", title: "Task", status: "human_review" });
    const activeWorkspace = createWorkspace("a");
    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());
    const gitProviderContext = createGitProviderContextFixture();
    const harness = await mountApprovalFlow(() =>
      createUseTaskApprovalFlowArgs({
        activeWorkspace,
        gitProviderContext,
        loadGitProviderContext: async () => {
          throw new Error("provider context read failed");
        },
        tasks: [task],
      }),
    );
    await act(async () => {
      startTaskDialogReads(harness.connection.queryClient, activeWorkspace, task, {
        kind: "workflow",
        action: "human_approve",
      });
    });
    expect(toastErrorMock).not.toHaveBeenCalled();

    await act(async () => latestHarnessValue?.openTaskApproval("TASK-1"));
    expect(expectApprovalModal().isLoading).toBe(false);
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Failed to load Git provider context",
      expect.objectContaining({ description: "provider context read failed" }),
    );
    await act(async () => harness.unmount());
  });

  test("defaults to pull_request mode when GitHub provider is available", async () => {
    const pendingApprovalContext = Promise.withResolvers<TaskApprovalContextLoadResult>();
    taskApprovalContextGetMock.mockImplementationOnce(async () => pendingApprovalContext.promise);

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          gitProviderContext: createGitProviderContextFixture(),
          loadGitProviderContext: async () => createGitProviderContextFixture(),
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [
            createTaskCardFixture({
              id: "TASK-1",
              title: "Ship approval flow",
              description: "Task description",
            }),
          ],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
    });

    expect(latestHarnessValue?.taskApprovalModal?.open).toBe(true);
    expect(expectApprovalModal().isLoading).toBe(true);
    expect(expectApprovalModal().mode).toBe("pull_request");

    pendingApprovalContext.resolve(
      createReadyTaskApprovalContextResult({
        publishTarget: undefined,
      }),
    );

    await act(async () => {
      await pendingApprovalContext.promise;
      await Promise.resolve();
    });

    expect(expectApprovalModal().isLoading).toBe(false);
    expect(expectApprovalModal().mode).toBe("pull_request");
    expect(expectApprovalModal().pullRequestDraftMode).toBe("generate_ai");
    expect(expectApprovalModal().pullRequestAvailable).toBe(true);

    await act(async () => {
      await harness.unmount();
    });
  });

  test("defaults to direct_merge mode when no git provider is available", async () => {
    const pendingApprovalContext = Promise.withResolvers<TaskApprovalContextLoadResult>();
    taskApprovalContextGetMock.mockImplementationOnce(async () => pendingApprovalContext.promise);

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [
            createTaskCardFixture({
              id: "TASK-1",
              title: "Ship approval flow",
              description: "Task description",
            }),
          ],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
    });

    expect(latestHarnessValue?.taskApprovalModal?.open).toBe(true);
    expect(expectApprovalModal().isLoading).toBe(true);
    expect(expectApprovalModal().mode).toBe("direct_merge");

    pendingApprovalContext.resolve(
      createReadyTaskApprovalContextResult({
        publishTarget: undefined,
      }),
    );

    await act(async () => {
      await pendingApprovalContext.promise;
      await Promise.resolve();
    });

    expect(expectApprovalModal().isLoading).toBe(false);
    expect(expectApprovalModal().mode).toBe("direct_merge");
    expect(expectApprovalModal().pullRequestAvailable).toBe(false);

    await act(async () => {
      await harness.unmount();
    });
  });

  test("keeps Pull Request mode visible but unavailable for a disabled provider", async () => {
    const context = createGitProviderContextFixture();
    const disabledContext = {
      ...context,
      config: { ...context.config, enabled: false },
      health: {
        ...context.health,
        enabled: false,
        available: false,
        reason: "Enable GitHub for this repository.",
      },
    } satisfies RepositoryGitProviderContext;
    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          gitProviderContext: disabledContext,
          loadGitProviderContext: async () => disabledContext,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    expect(expectApprovalModal().mode).toBe("pull_request");
    expect(expectApprovalModal().pullRequestSupported).toBe(true);
    expect(expectApprovalModal().pullRequestAvailable).toBe(false);
    expect(expectApprovalModal().pullRequestUnavailableReason).toBe(
      "Enable GitHub for this repository.",
    );

    await act(async () => {
      await harness.unmount();
    });
  });

  test("uses current provider health and read errors while the approval modal is open", async () => {
    const healthyContext = createGitProviderContextFixture();
    let gitProviderContext: RepositoryGitProviderContext | undefined = healthyContext;
    let gitProviderContextError: Error | null = null;
    const requestPullRequestGeneration = mock(async () => "builder-session-pr");
    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          gitProviderContext,
          gitProviderContextError,
          loadGitProviderContext: async () => healthyContext,
          requestPullRequestGeneration,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);
    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    gitProviderContext = {
      ...healthyContext,
      health: {
        ...healthyContext.health,
        available: false,
        reason: "Run `gh auth login` to connect GitHub.",
      },
    };
    await harness.update(undefined);

    expect(expectApprovalModal().pullRequestSupported).toBe(true);
    expect(expectApprovalModal().pullRequestAvailable).toBe(false);
    expect(expectApprovalModal().pullRequestUnavailableReason).toBe(
      "Run `gh auth login` to connect GitHub.",
    );

    gitProviderContext = healthyContext;
    gitProviderContextError = new Error("provider context refresh failed");
    await harness.update(undefined);

    expect(expectApprovalModal().mode).toBe("pull_request");
    expect(expectApprovalModal().pullRequestSupported).toBe(true);
    expect(expectApprovalModal().pullRequestAvailable).toBe(false);
    expect(expectApprovalModal().pullRequestUnavailableReason).toBe(
      "Could not load the current Git provider: provider context refresh failed",
    );
    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });
    expect(requestPullRequestGeneration).not.toHaveBeenCalled();
    expect(taskPullRequestUpsertMock).not.toHaveBeenCalled();

    gitProviderContext = undefined;
    gitProviderContextError = null;
    await harness.update(undefined);

    expect(expectApprovalModal().mode).toBe("pull_request");
    expect(expectApprovalModal().pullRequestSupported).toBe(true);
    expect(expectApprovalModal().pullRequestAvailable).toBe(false);
    expect(expectApprovalModal().pullRequestUnavailableReason).toBe(
      "Checking the current Git provider.",
    );

    await harness.unmount();
  });

  test("uses current provider capabilities while the approval modal is open", async () => {
    const healthyContext = createGitProviderContextFixture();
    let gitProviderContext: RepositoryGitProviderContext | undefined = healthyContext;
    const requestPullRequestGeneration = mock(async () => "builder-session-pr");
    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          gitProviderContext,
          loadGitProviderContext: async () => healthyContext,
          requestPullRequestGeneration,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);
    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    gitProviderContext = {
      ...healthyContext,
      descriptor: {
        ...healthyContext.descriptor,
        capabilities: {
          ...healthyContext.descriptor.capabilities,
          supportsPullRequests: false,
        },
      },
    };
    await harness.update(undefined);

    expect(expectApprovalModal().pullRequestSupported).toBe(false);
    expect(expectApprovalModal().pullRequestAvailable).toBe(false);
    expect(expectApprovalModal().mode).toBe("direct_merge");
    expect(requestPullRequestGeneration).not.toHaveBeenCalled();
    expect(taskPullRequestUpsertMock).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("reopens in direct merge completion stage when a local merge is already recorded", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({
        workingDirectory: undefined,
        defaultMergeMethod: "rebase",
        directMerge: {
          method: "rebase",
          sourceBranch: "odt/TASK-1",
          targetBranch: { remote: "origin", branch: "main" },
          mergedAt: "2026-03-12T12:00:00Z",
        },
      }),
    );

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });

    expect(latestHarnessValue?.taskApprovalModal?.stage).toBe("complete_direct_merge");

    await act(async () => {
      await harness.unmount();
    });
  });

  test("opens the recovery modal when the builder worktree is missing", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(createMissingWorktreeApprovalContextResult());

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    expect(latestHarnessValue?.taskApprovalModal?.stage).toBe("missing_worktree");
    expect(toastErrorMock).not.toHaveBeenCalled();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("shows a missing builder context as the approval-context error", async () => {
    taskApprovalContextGetMock.mockImplementationOnce(async () => {
      throw new Error(
        "Human approval requires a builder worktree for task TASK-1. Start Builder first.",
      );
    });

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(expectApprovalModal().approvalContextError).toBe(
        "Human approval requires a builder worktree for task TASK-1. Start Builder first.",
      );
    });
    expect(expectApprovalModal().mode).toBe("close_task");

    await act(async () => {
      await harness.unmount();
    });
  });

  test("keeps Close Task open while another action runs and closes with the cleanup choice after it finishes", async () => {
    const continuation = Promise.withResolvers<void>();
    const onCommitted = mock(() => continuation.promise);
    taskApprovalContextGetMock.mockResolvedValueOnce(createReadyTaskApprovalContextResult());
    hostClientFakes.taskMergeStatusGet = async (scope) => ({
      ...scope,
      autoCloseFailures: [],
      tasks: [
        {
          taskId: "TASK-1",
          branch: "odt/TASK-1",
          targetBranch: { remote: "origin", branch: "main" },
          result: { kind: "merged", checkedAt: "2026-10-25T10:00:00.000Z", branchOid: "tip" },
        },
      ],
    });

    const harness = await mountApprovalFlow(() => createUseTaskApprovalFlowArgs({}));

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1", { onCommitted });
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();
    expect(expectApprovalModal().mode).toBe("close_task");

    await act(async () => {
      expectApprovalModal().onRemoveWorktreeChange(false);
    });

    const resetTask = Promise.withResolvers<void>();
    const runningReset = harness.connection.backgroundOperations.run(
      {
        workspace: { workspaceId: "workspace-repo" },
        target: { kind: "task", taskId: "TASK-1" },
        action: "Reset task",
      },
      () => resetTask.promise,
    );
    await act(async () => expectApprovalModal().onConfirm());
    expect(expectApprovalModal().errorMessage).toContain("Wait for it to finish.");
    expect(closeTaskMock).not.toHaveBeenCalled();
    expect(onCommitted).not.toHaveBeenCalled();

    resetTask.resolve();
    await runningReset;
    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    expect(closeTaskMock).toHaveBeenCalledWith("TASK-1", { removeWorktree: false });
    expect(taskDirectMergeMock).not.toHaveBeenCalled();
    expect(onCommitted).toHaveBeenCalledTimes(1);
    await waitForTaskApprovalModalClosed();
    await act(async () => continuation.resolve());
    await waitForTaskApprovalModalClosed();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("completes missing-builder recovery when Pull Request health is unavailable", async () => {
    const healthyContext = createGitProviderContextFixture();
    const unavailableContext = {
      ...healthyContext,
      health: {
        ...healthyContext.health,
        available: false,
        reason: "Run `gh auth login` to connect GitHub.",
      },
    } satisfies RepositoryGitProviderContext;
    taskApprovalContextGetMock.mockResolvedValueOnce(createMissingWorktreeApprovalContextResult());

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          gitProviderContext: unavailableContext,
          loadGitProviderContext: async () => unavailableContext,
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
          closeTask: closeTaskMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectMissingWorktreeModal().onCloseMissingWorktree();
      await Promise.resolve();
    });

    expect(closeTaskMock).toHaveBeenCalledWith("TASK-1", { removeWorktree: true });
    await waitForTaskApprovalModalClosed();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("dismisses the recovery modal when submitting a close that later fails", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(createMissingWorktreeApprovalContextResult());
    closeTaskMock.mockImplementationOnce(async () => {
      throw new Error("Task is no longer reviewable");
    });

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
          closeTask: closeTaskMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectMissingWorktreeModal().onCloseMissingWorktree();
      await Promise.resolve();
    });

    await waitForTaskApprovalModalClosed();
    expect(toastErrorMock).not.toHaveBeenCalledWith("Could not approve task", expect.anything());

    await act(async () => {
      await harness.unmount();
    });
  });

  test("only closes the recovery modal after reset handoff succeeds", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(createMissingWorktreeApprovalContextResult());
    openResetImplementationMock.mockReturnValueOnce(false).mockReturnValueOnce(true);

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [
            createTaskCardFixture({
              id: "TASK-1",
              title: "Task",
              status: "human_review",
              availableActions: ["reset_implementation"],
            }),
          ],
          requestPullRequestGeneration: async () => undefined,
          openResetImplementation: openResetImplementationMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();
    // The reset control uses the label of the workflow action that resets the worktree.
    expect(expectMissingWorktreeModal().resetLabel).toBe("Reset Implementation");

    await act(async () => {
      expectMissingWorktreeModal().onResetMissingWorktree();
      await Promise.resolve();
    });

    expect(openResetImplementationMock).toHaveBeenNthCalledWith(
      1,
      "TASK-1",
      "reset-implementation",
    );
    expect(latestHarnessValue?.taskApprovalModal?.open).toBe(true);

    await act(async () => {
      expectMissingWorktreeModal().onResetMissingWorktree();
      await Promise.resolve();
    });

    expect(openResetImplementationMock).toHaveBeenNthCalledWith(
      2,
      "TASK-1",
      "reset-implementation",
    );
    await waitForTaskApprovalModalClosed();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("keeps the recovery modal when the task offers no worktree reset", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(createMissingWorktreeApprovalContextResult());

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
          openResetImplementation: openResetImplementationMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();
    // Without a worktree reset action, the platforms hide the reset control.
    expect(expectMissingWorktreeModal().resetLabel).toBeNull();

    await act(async () => {
      expectMissingWorktreeModal().onResetMissingWorktree();
      await Promise.resolve();
    });

    expect(openResetImplementationMock).not.toHaveBeenCalled();
    expect(latestHarnessValue?.taskApprovalModal?.open).toBe(true);

    await act(async () => {
      await harness.unmount();
    });
  });

  test("keeps Close Task available when the approval context read fails", async () => {
    taskApprovalContextGetMock.mockImplementationOnce(async () => {
      throw new Error("Builder branch is detached");
    });

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
          closeTask: closeTaskMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    expect(expectApprovalModal()).toMatchObject({
      mode: "close_task",
      approvalContextError: "Builder branch is detached",
    });
    expect(toastErrorMock).not.toHaveBeenCalled();

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    expect(closeTaskMock).toHaveBeenCalledWith("TASK-1", { removeWorktree: true });
    await waitForTaskApprovalModalClosed();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("refetches approval context on reopen so worktree status is current", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({
        hasUncommittedChanges: true,
        uncommittedFileCount: 2,
      }),
    );
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({
        hasUncommittedChanges: false,
        uncommittedFileCount: 0,
      }),
    );

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });

    expect(expectApprovalModal().hasUncommittedChanges).toBe(true);

    await act(async () => {
      latestHarnessValue?.taskApprovalModal?.onOpenChange(false);
      await Promise.resolve();
    });

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });

    expect(taskApprovalContextGetMock).toHaveBeenCalledTimes(2);
    expect(expectApprovalModal().hasUncommittedChanges).toBe(false);
    expect(expectApprovalModal().uncommittedFileCount).toBe(0);

    await act(async () => {
      await harness.unmount();
    });
  });

  test("ignores a stale approval-context response from a superseded open cycle", async () => {
    const firstContext = Promise.withResolvers<TaskApprovalContextLoadResult>();
    taskApprovalContextGetMock.mockImplementationOnce(async () => firstContext.promise);
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({
        taskId: "TASK-2",
        defaultMergeMethod: "rebase",
        hasUncommittedChanges: false,
      }),
    );

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [
            createTaskCardFixture({ id: "TASK-1", title: "Task 1" }),
            createTaskCardFixture({ id: "TASK-2", title: "Task 2" }),
          ],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
    });

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-2");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    expect(latestHarnessValue?.taskApprovalModal?.taskId).toBe("TASK-2");
    expect(expectApprovalModal().mergeMethod).toBe("rebase");
    expect(expectApprovalModal().hasUncommittedChanges).toBe(false);

    firstContext.resolve(
      createReadyTaskApprovalContextResult({
        defaultMergeMethod: "squash",
        hasUncommittedChanges: true,
        uncommittedFileCount: 3,
      }),
    );

    await act(async () => {
      await firstContext.promise;
      await Promise.resolve();
    });

    expect(latestHarnessValue?.taskApprovalModal?.taskId).toBe("TASK-2");
    expect(expectApprovalModal().mergeMethod).toBe("rebase");
    expect(expectApprovalModal().hasUncommittedChanges).toBe(false);
    expect(expectApprovalModal().uncommittedFileCount).toBe(0);

    await act(async () => {
      await harness.unmount();
    });
  });

  test("publishes and completes a pending direct merge", async () => {
    taskDirectMergeMock.mockResolvedValueOnce({
      outcome: "completed" as const,
      task: toWireTaskCard(createTaskCardFixture({ id: "TASK-1", status: "human_review" })),
    });
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({
        targetBranch: { remote: "upstream", branch: "main" },
        publishTarget: { remote: "upstream", branch: "main" },
      }),
    );
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({
        targetBranch: { remote: "upstream", branch: "main" },
        publishTarget: { remote: "upstream", branch: "main" },
        directMerge: {
          method: "merge_commit",
          sourceBranch: "odt/TASK-1",
          targetBranch: { remote: "upstream", branch: "main" },
          mergedAt: "2026-03-12T12:00:00Z",
        },
      }),
    );

    const storage = createMemoryClientStorage();
    const draftIdentity = createDraftIdentity("builder-session");
    writeTestDraft(storage, draftIdentity, "pending direct merge draft");

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness, { storage });

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onMergeMethodChange("squash");
      expectApprovalModal().onSquashCommitMessageChange("feat: merged task");
      await Promise.resolve();
    });

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(latestHarnessValue?.taskApprovalModal?.stage).toBe("complete_direct_merge");
    });
    expect(storage.getItem(toAgentChatDraftStorageKey(draftIdentity))).not.toBeNull();

    await act(async () => {
      expectCompletionModal().onCompleteDirectMerge();
      await Promise.resolve();
    });

    expect(taskDirectMergeMock).toHaveBeenCalledWith({ workspaceId: "workspace-repo" }, "TASK-1", {
      expected: {
        taskStatus: "human_review",
        sourceBranch: "odt/TASK-1",
        targetBranch: { remote: "upstream", branch: "main" },
      },
      mergeMethod: "squash",
      squashCommitMessage: "feat: merged task",
      removeWorktree: true,
    });
    expect(gitPushBranchMock).not.toHaveBeenCalled();
    expect(taskDirectMergeCompleteMock).toHaveBeenCalledWith(
      { workspaceId: "workspace-repo" },
      "TASK-1",
      true,
      expect.objectContaining({
        expectedMerge: expect.objectContaining({ sourceBranch: "odt/TASK-1" }),
        expectedPublication: expect.objectContaining({
          remote: "upstream",
          sourceOid: "a".repeat(40),
          destinations: [{ identity: "destination", label: "/reviewed.git" }],
        }),
      }),
    );
    expect(storage.getItem(toAgentChatDraftStorageKey(draftIdentity))).toBeNull();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("closes after direct merge without offering a push step for local-only target branches", async () => {
    const storage = createMemoryClientStorage();
    const draftIdentity = createDraftIdentity("builder-session");
    writeTestDraft(storage, draftIdentity, "direct merge draft");
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({
        targetBranch: { branch: "release/2026.03" },
        publishTarget: undefined,
      }),
    );

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness, { storage });

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    expect(taskDirectMergeMock).toHaveBeenCalledWith({ workspaceId: "workspace-repo" }, "TASK-1", {
      expected: {
        taskStatus: "human_review",
        sourceBranch: "odt/TASK-1",
        targetBranch: { branch: "release/2026.03" },
      },
      mergeMethod: "merge_commit",
      squashCommitMessage: undefined,
      removeWorktree: true,
    });
    expect(gitPushBranchMock).not.toHaveBeenCalled();
    expect(taskDirectMergeCompleteMock).not.toHaveBeenCalled();
    expect(storage.getItem(toAgentChatDraftStorageKey(draftIdentity))).toBeNull();
    await waitForTaskApprovalModalClosed();
    expect(latestHarnessValue?.taskApprovalModal).toBeNull();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("reports cleanup target lookup failure after direct merge succeeds", async () => {
    agentSessionsListForTasksMock.mockImplementationOnce(async () => {
      throw new Error("session lookup failed");
    });
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({ publishTarget: undefined }),
    );

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    expect(agentSessionsListForTasksMock).toHaveBeenCalledWith({ workspaceId: "workspace-repo" }, [
      "TASK-1",
    ]);
    expect(taskDirectMergeMock).toHaveBeenCalledWith({ workspaceId: "workspace-repo" }, "TASK-1", {
      expected: {
        taskStatus: "human_review",
        sourceBranch: "odt/TASK-1",
        targetBranch: { remote: "origin", branch: "main" },
      },
      mergeMethod: "merge_commit",
      squashCommitMessage: undefined,
      removeWorktree: true,
    });
    await waitForTaskApprovalModalClosed();
    expect(toastErrorMock).toHaveBeenCalledWith("Could not clear message drafts", {
      description: "The task change is saved. session lookup failed",
    });

    await act(async () => {
      await harness.unmount();
    });
  });

  test("reports cleanup target lookup failure after direct merge completion succeeds", async () => {
    agentSessionsListForTasksMock.mockImplementationOnce(async () => {
      throw new Error("session lookup failed");
    });
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({
        publishTarget: { remote: "origin", branch: "main" },
        directMerge: {
          method: "merge_commit",
          sourceBranch: "odt/TASK-1",
          targetBranch: { remote: "origin", branch: "main" },
          mergedAt: "2026-03-12T12:00:00Z",
        },
      }),
    );

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();
    expect(latestHarnessValue?.taskApprovalModal?.stage).toBe("complete_direct_merge");

    await act(async () => {
      expectCompletionModal().onCompleteDirectMerge();
      await Promise.resolve();
    });

    expect(agentSessionsListForTasksMock).toHaveBeenCalledWith({ workspaceId: "workspace-repo" }, [
      "TASK-1",
    ]);
    expect(gitPushBranchMock).not.toHaveBeenCalled();
    expect(taskDirectMergeCompleteMock).toHaveBeenCalledWith(
      { workspaceId: "workspace-repo" },
      "TASK-1",
      true,
      expect.any(Object),
    );
    await waitForTaskApprovalModalClosed();
    expect(toastErrorMock).toHaveBeenCalledWith("Could not clear message drafts", {
      description: "The task change is saved. session lookup failed",
    });

    await act(async () => {
      await harness.unmount();
    });
  });

  test("opens the git conflict dialog when direct merge returns conflicts", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({ publishTarget: undefined }),
    );
    taskDirectMergeMock.mockResolvedValueOnce(createConflictDirectMergeResult());

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    expect(latestHarnessValue?.taskApprovalModal).toBeNull();
    expect(latestHarnessValue?.taskGitConflictDialog?.open).toBe(true);
    expect(latestHarnessValue?.taskGitConflictDialog?.conflict).toEqual({
      operation: "direct_merge_merge_commit",
      currentBranch: null,
      targetBranch: "main",
      conflictedFiles: ["src/app.ts"],
      output: "conflict output",
      workingDir: null,
    });

    await act(async () => {
      await harness.unmount();
    });
  });

  test("sends one direct merge for a double tap that comes before the submitting state renders", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({ publishTarget: undefined }),
    );
    taskDirectMergeMock.mockResolvedValueOnce(createConflictDirectMergeResult());

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      const modal = expectApprovalModal();
      modal.onConfirm();
      modal.onConfirm();
      await Promise.resolve();
    });

    expect(taskDirectMergeMock).toHaveBeenCalledTimes(1);
    expect(latestHarnessValue?.taskGitConflictDialog?.open).toBe(true);

    await act(async () => {
      await harness.unmount();
    });
  });

  test("reopens approval in direct_merge mode after aborting a git conflict", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({ publishTarget: undefined }),
    );
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({ publishTarget: undefined }),
    );
    taskDirectMergeMock.mockResolvedValueOnce(
      createConflictDirectMergeResult({
        currentBranch: "odt/TASK-1",
        workingDir: "/repo/.worktrees/task-1",
      }),
    );

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    await act(async () => {
      latestHarnessValue?.taskGitConflictDialog?.onAbort();
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    expect(gitAbortConflictMock).toHaveBeenCalledWith(
      expect.objectContaining(testRunnerWorkspace("workspace-repo")),
      "direct_merge_merge_commit",
      "/repo/.worktrees/task-1",
    );
    expect(expectApprovalModal().mode).toBe("direct_merge");
    expect(latestHarnessValue?.taskGitConflictDialog).toBeNull();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("keeps the git conflict dialog open when Ask Builder does not start a resolution session", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({ publishTarget: undefined }),
    );
    taskDirectMergeMock.mockResolvedValueOnce(
      createConflictDirectMergeResult({
        currentBranch: "odt/TASK-1",
        workingDir: "/repo/.worktrees/task-1",
      }),
    );
    const onResolveGitConflictMock = mock(async () => false as const);

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
          onResolveGitConflict: onResolveGitConflictMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    await act(async () => {
      latestHarnessValue?.taskGitConflictDialog?.onAskBuilder();
      await Promise.resolve();
    });

    expect(onResolveGitConflictMock).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "direct_merge_merge_commit" }),
      "TASK-1",
    );
    expect(latestHarnessValue?.taskGitConflictDialog?.open).toBe(true);
    expect(latestHarnessValue?.taskGitConflictDialog?.isHandlingConflict).toBe(false);
    expect(latestHarnessValue?.taskGitConflictDialog?.conflictAction).toBeNull();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("closes the git conflict dialog and warns when the Builder request result is unknown", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({ publishTarget: undefined }),
    );
    taskDirectMergeMock.mockResolvedValueOnce(
      createConflictDirectMergeResult({
        currentBranch: "odt/TASK-1",
        workingDir: "/repo/.worktrees/task-1",
      }),
    );
    const onResolveGitConflictMock = mock(async () => ({
      outcome: "uncertain" as const,
      recipient: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "builder-1",
        runtimeKind: "opencode" as const,
        workingDirectory: "/repo/.worktrees/task-1",
      },
      submissionId: "submission-1",
    }));

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
          onResolveGitConflict: onResolveGitConflictMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    await act(async () => {
      latestHarnessValue?.taskGitConflictDialog?.onAskBuilder();
      await Promise.resolve();
    });

    expect(onResolveGitConflictMock).toHaveBeenCalledTimes(1);
    expect(latestHarnessValue?.taskGitConflictDialog).toBeNull();
    expect(toastWarningMock).toHaveBeenCalledWith(
      "Conflict request not confirmed",
      expect.objectContaining({
        description:
          "The app did not get a confirmation for the request. Check the session before you send it again.",
      }),
    );

    await act(async () => {
      await harness.unmount();
    });
  });

  test("surfaces Ask Builder failures without closing the git conflict dialog", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({ publishTarget: undefined }),
    );
    taskDirectMergeMock.mockResolvedValueOnce(
      createConflictDirectMergeResult({
        currentBranch: "odt/TASK-1",
        workingDir: "/repo/.worktrees/task-1",
      }),
    );
    const onResolveGitConflictMock = mock(async () => {
      throw new Error("Builder unavailable");
    });

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
          onResolveGitConflict: onResolveGitConflictMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    await act(async () => {
      latestHarnessValue?.taskGitConflictDialog?.onAskBuilder();
      await Promise.resolve();
    });

    expect(latestHarnessValue?.taskGitConflictDialog?.open).toBe(true);
    expect(latestHarnessValue?.taskGitConflictDialog?.isHandlingConflict).toBe(false);
    expect(latestHarnessValue?.taskGitConflictDialog?.conflictAction).toBeNull();
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Could not send conflict request to Builder",
      expect.objectContaining({ description: "Builder unavailable" }),
    );

    await act(async () => {
      await harness.unmount();
    });
  });

  test("creates a pull request manually, refreshes tasks, and closes the modal", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(createReadyTaskApprovalContextResult());

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          gitProviderContext: createGitProviderContextFixture(),
          loadGitProviderContext: async () => createGitProviderContextFixture(),
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [
            createTaskCardFixture({
              id: "TASK-1",
              title: "Ship approval flow",
              description: "Task description",
            }),
          ],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onPullRequestDraftModeChange("manual");
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(expectApprovalModal().pullRequestDraftMode).toBe("manual");
    });

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    await waitForTaskApprovalModalClosed();
    expect(taskPullRequestUpsertMock).toHaveBeenCalledWith(
      { workspaceId: "workspace-repo" },
      "TASK-1",
      "Ship approval flow",
      "Task description",
    );
    await waitForTaskApprovalModalClosed();
    expect(toastSuccessMock).toHaveBeenCalledWith(
      "Pull request created",
      expect.objectContaining({ description: "PR #17" }),
    );

    await act(async () => {
      await harness.unmount();
    });
  });

  test("closes the approval modal only after AI pull request generation starts a builder session", async () => {
    const requestPullRequestGenerationDeferred = Promise.withResolvers<string | undefined>();
    const requestPullRequestGenerationMock = mock(
      async () => requestPullRequestGenerationDeferred.promise,
    );
    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          gitProviderContext: createGitProviderContextFixture(),
          loadGitProviderContext: async () => createGitProviderContextFixture(),
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: requestPullRequestGenerationMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    expect(expectApprovalModal().mode).toBe("pull_request");
    expect(expectApprovalModal().pullRequestDraftMode).toBe("generate_ai");

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    expect(latestHarnessValue?.taskApprovalModal?.open).toBe(true);
    expect(latestHarnessValue?.taskApprovalModal?.isSubmitting).toBe(true);
    expect(requestPullRequestGenerationMock).toHaveBeenCalledWith("TASK-1");
    expect(taskPullRequestUpsertMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();

    requestPullRequestGenerationDeferred.resolve("builder-session-pr");

    await act(async () => {
      await requestPullRequestGenerationDeferred.promise;
      await Promise.resolve();
    });
    expect(latestHarnessValue?.taskApprovalModal).toBeNull();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("keeps the approval modal open when AI pull request generation is cancelled", async () => {
    const requestPullRequestGenerationMock = mock(async () => undefined);
    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());

    const { useTaskApprovalFlow } = await import("./use-task-approval-flow");

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          gitProviderContext: createGitProviderContextFixture(),
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: requestPullRequestGenerationMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onModeChange("pull_request");
      expectApprovalModal().onPullRequestDraftModeChange("generate_ai");
      await Promise.resolve();
    });

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    expect(requestPullRequestGenerationMock).toHaveBeenCalledWith("TASK-1");
    expect(latestHarnessValue?.taskApprovalModal?.open).toBe(true);
    expect(latestHarnessValue?.taskApprovalModal?.isSubmitting).toBe(false);
    expect(expectApprovalModal().mode).toBe("pull_request");
    expect(latestHarnessValue?.taskApprovalModal?.errorMessage).toBeNull();
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(taskPullRequestUpsertMock).not.toHaveBeenCalled();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("does not let a stale PR-generation cancellation unlock a newer loading modal", async () => {
    const requestPullRequestGenerationDeferred = Promise.withResolvers<string | undefined>();
    const requestPullRequestGenerationMock = mock(
      async () => requestPullRequestGenerationDeferred.promise,
    );
    const secondApprovalContext = Promise.withResolvers<TaskApprovalContextLoadResult>();

    taskApprovalContextGetMock.mockImplementation(
      async (_workspace: import("@openducktor/contracts").WorkspaceRef, taskId: string) => {
        if (taskId === "TASK-1") {
          return createReadyTaskApprovalContextResult({
            taskId,
          });
        }

        return secondApprovalContext.promise;
      },
    );

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          gitProviderContext: createGitProviderContextFixture(),
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [
            createTaskCardFixture({ id: "TASK-1", title: "Task 1" }),
            createTaskCardFixture({ id: "TASK-2", title: "Task 2" }),
          ],
          requestPullRequestGeneration: requestPullRequestGenerationMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onModeChange("pull_request");
      expectApprovalModal().onPullRequestDraftModeChange("generate_ai");
      await Promise.resolve();
    });

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    expect(latestHarnessValue?.taskApprovalModal?.taskId).toBe("TASK-1");
    expect(latestHarnessValue?.taskApprovalModal?.isSubmitting).toBe(true);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-2");
      await Promise.resolve();
    });

    expect(latestHarnessValue?.taskApprovalModal?.taskId).toBe("TASK-2");
    expect(expectApprovalModal().isLoading).toBe(true);

    requestPullRequestGenerationDeferred.resolve(undefined);

    await act(async () => {
      await requestPullRequestGenerationDeferred.promise;
      await Promise.resolve();
    });

    expect(latestHarnessValue?.taskApprovalModal?.taskId).toBe("TASK-2");
    expect(expectApprovalModal().isLoading).toBe(true);
    expect(latestHarnessValue?.taskApprovalModal?.isSubmitting).toBe(false);

    secondApprovalContext.resolve(
      createReadyTaskApprovalContextResult({
        taskId: "TASK-2",
      }),
    );

    await act(async () => {
      await secondApprovalContext.promise;
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    expect(latestHarnessValue?.taskApprovalModal?.taskId).toBe("TASK-2");
    expect(expectApprovalModal().mode).toBe("direct_merge");

    await act(async () => {
      await harness.unmount();
    });
  });

  test("keeps the modal open when pull request generation cannot start", async () => {
    taskApprovalContextGetMock.mockResolvedValue(createReadyTaskApprovalContextResult());
    const requestPullRequestGenerationMock = mock(async () => {
      throw new Error("Generation crashed");
    });

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          gitProviderContext: createGitProviderContextFixture(),
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: requestPullRequestGenerationMock,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    await act(async () => {
      expectApprovalModal().onModeChange("pull_request");
      expectApprovalModal().onPullRequestDraftModeChange("generate_ai");
      await Promise.resolve();
    });

    await act(async () => {
      expectApprovalModal().onConfirm();
      await Promise.resolve();
    });

    expect(requestPullRequestGenerationMock).toHaveBeenCalledTimes(1);
    expect(latestHarnessValue?.taskApprovalModal?.open).toBe(true);
    expect(latestHarnessValue?.taskApprovalModal?.isSubmitting).toBe(false);
    expect(expectApprovalModal().mode).toBe("pull_request");
    expect(latestHarnessValue?.taskApprovalModal?.errorMessage).toBe("Generation crashed");
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Could not approve task",
      expect.objectContaining({ description: "Generation crashed" }),
    );
    expect(taskPullRequestUpsertMock).not.toHaveBeenCalled();

    await act(async () => {
      await harness.unmount();
    });
  });

  test("keeps direct-merge completion recoverable when publish configuration is incomplete", async () => {
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({
        publishTarget: { branch: "main" },
        directMerge: {
          method: "merge_commit",
          sourceBranch: "odt/TASK-1",
          targetBranch: { branch: "main" },
          mergedAt: "2026-03-12T12:00:00Z",
        },
      }),
    );

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    expect(latestHarnessValue?.taskApprovalModal?.stage).toBe("complete_direct_merge");

    await act(async () => {
      expectCompletionModal().onCompleteDirectMerge();
      await Promise.resolve();
    });

    expect(latestHarnessValue?.taskApprovalModal?.open).toBe(true);
    expect(latestHarnessValue?.taskApprovalModal?.stage).toBe("complete_direct_merge");
    expect(latestHarnessValue?.taskApprovalModal?.isSubmitting).toBe(false);
    expect(latestHarnessValue?.taskApprovalModal?.errorMessage).toBe(
      "The push details are missing. Open the approval again, then choose Publish and complete.",
    );
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Could not finish merge",
      expect.objectContaining({
        description:
          "The push details are missing. Open the approval again, then choose Publish and complete.",
      }),
    );

    await act(async () => {
      await harness.unmount();
    });
  });

  test("uses a fallback message when direct-merge publish fails without output", async () => {
    taskDirectMergeCompleteMock.mockRejectedValueOnce(
      new Error("Publication failed. Review the recorded destination."),
    );
    taskApprovalContextGetMock.mockResolvedValueOnce(
      createReadyTaskApprovalContextResult({
        directMerge: {
          method: "merge_commit",
          sourceBranch: "odt/TASK-1",
          targetBranch: { remote: "origin", branch: "main" },
          mergedAt: "2026-03-12T12:00:00Z",
        },
      }),
    );

    const Harness = (): ReactElement | null => {
      latestHarnessValue = useTaskApprovalFlow(
        createUseTaskApprovalFlowArgs({
          activeWorkspace: {
            workspaceId: "workspace-repo",
            workspaceName: "Repo",
            checkout: testWorkspaceRecordCheckout("/repo"),
          },
          tasks: [createTaskCardFixture({ id: "TASK-1", title: "Task" })],
          requestPullRequestGeneration: async () => undefined,
        }),
      );
      return null;
    };

    const harness = await mountApprovalHarness(Harness);

    await act(async () => {
      latestHarnessValue?.openTaskApproval("TASK-1");
      await Promise.resolve();
    });
    await waitForTaskApprovalModalLoaded();

    expect(latestHarnessValue?.taskApprovalModal?.stage).toBe("complete_direct_merge");

    await act(async () => {
      expectCompletionModal().onCompleteDirectMerge();
      await Promise.resolve();
    });

    expect(latestHarnessValue?.taskApprovalModal?.errorMessage).toBe(
      "Publication failed. Review the recorded destination.",
    );
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Could not finish merge",
      expect.objectContaining({
        description: "Publication failed. Review the recorded destination.",
      }),
    );

    await act(async () => {
      await harness.unmount();
    });
  });
});
