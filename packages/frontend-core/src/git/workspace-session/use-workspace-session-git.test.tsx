import { TEST_RUNNER_ID, testWorkspaceRecordCheckouts } from "../../test-support/runner-fixture";
import "../../test-support/dom-environment";
import { expect, test } from "bun:test";
import {
  type GitTargetBranch,
  effectiveRepoConfigSchema,
  type WorkspaceSession,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import {
  workspaceSessionListQueryOptions,
  workspaceSessionQueryKeys,
} from "../../queries/workspace-sessions";
import { VISIBLE_APP } from "../../test-support/app-visibility-fake";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import type { ActiveWorkspace } from "../../types/session-slices";
import { requireWorkspaceCheckoutRef } from "../../workspaces/workspace-runner";
import { sessionWorkFolder } from "../../workspace-sessions/session-work-folder";
import { useSessionTarget, useWorkspaceSessionGit } from "./use-workspace-session-git";
import {
  sessionFolderExecutionTarget,
  workspaceSessionRecord,
} from "../../test-support/workspace-session-fixtures";
import { UNUSED_NO_PROJECT_WORKSPACE } from "../../workspaces/workspace-functions";
import { resetGitWorkingDirectoryQueries } from "../../queries/git";

const workspace: ActiveWorkspace = {
  workspaceId: "workspace-1",
  workspaceName: "Repo",
  checkouts: testWorkspaceRecordCheckouts("/repo"),
};

const chat = (targetBranch: GitTargetBranch | null): WorkspaceSession =>
  workspaceSessionRecord("chat-1", {
    runtimeKind: "opencode",
    executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
    manualTitle: "Chat",
    targetBranch,
  });

/** A view keeps one checkout object while the workspace does not change. */
const CHECKOUT = requireWorkspaceCheckoutRef(workspace, TEST_RUNNER_ID);

const renderGit = (record: WorkspaceSession, client: Partial<HostClient>) => {
  const connection = createTestClientConnection({
    client: {
      workspaceGetRepoConfig: async () =>
        effectiveRepoConfigSchema.parse({
          workspaceId: "workspace-1",
          workspaceName: "Repo",
          environment: {},
          checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
          defaultTargetBranch: { remote: "origin", branch: "develop" },
        }),
      ...client,
    },
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
  );
  const view = renderHook(
    ({ session, isReadable }) => {
      const target = useSessionTarget(workspace.workspaceId, { kind: "session", record: session });
      const git = useWorkspaceSessionGit({
        repo: CHECKOUT,
        isReadable,
        folder: sessionWorkFolder({ kind: "session", record: session }, "/repo"),
        target,
        activeBranch: { name: "feature/local", detached: false },
        isSwitchingBranch: false,
        visibility: VISIBLE_APP,
      });
      return { ...git, applyTarget: target.applyTarget };
    },
    { wrapper, initialProps: { session: record, isReadable: true } },
  );
  return { ...view, queryClient: connection.queryClient };
};

test("clearing an archiving chat's worktree does not read it again", async () => {
  const directory = "/repo/worktree";
  const session: WorkspaceSession = {
    ...chat(null),
    executionTarget: {
      kind: "local_worktree",
      workingDirectory: directory,
      branchName: "feature",
      worktreeState: "present",
    },
  };
  let reads = 0;
  const view = renderGit(session, {
    gitGetCurrentBranch: async () => {
      reads++;
      return { name: "feature", detached: false };
    },
  });
  try {
    await waitFor(() => expect(view.result.current.branch.branchReady).toBe(true));
    view.rerender({ session, isReadable: false });
    await act(() => resetGitWorkingDirectoryQueries(view.queryClient, CHECKOUT, directory));
    expect(reads).toBe(1);
    view.rerender({ session, isReadable: true });
    await waitFor(() => expect(reads).toBe(2));
  } finally {
    view.unmount();
  }
});

test("a chat with a saved target compares with it", () => {
  const view = renderGit(chat({ branch: "release" }), {});
  try {
    expect(view.result.current.target).toEqual({ branch: "release" });
    expect(view.result.current.savedTarget).toEqual({ branch: "release" });
    expect(view.result.current.targetError).toBeNull();
  } finally {
    view.unmount();
  }
});

test("a chat with no saved target follows the repository default", async () => {
  const view = renderGit(chat(null), {});
  try {
    expect(view.result.current.target).toBeNull();
    await waitFor(() =>
      expect(view.result.current.target).toEqual({ remote: "origin", branch: "develop" }),
    );
    expect(view.result.current.savedTarget).toBeNull();
  } finally {
    view.unmount();
  }
});

test("a chat with no saved target reports a failed repository default read", async () => {
  const view = renderGit(chat(null), {
    workspaceGetRepoConfig: async () => {
      throw new Error("Settings file is unreadable.");
    },
  });
  try {
    await waitFor(() =>
      expect(view.result.current.targetError).toBe(
        "Could not read the default target branch: Settings file is unreadable.",
      ),
    );
  } finally {
    view.unmount();
  }
});

test("a worktree chat with no saved target cannot use a Tracked upstream default", async () => {
  const worktreeChat: WorkspaceSession = {
    ...chat(null),
    executionTarget: {
      kind: "local_worktree",
      workingDirectory: "/repo/worktree",
      branchName: "feature",
      worktreeState: "present",
    },
  };
  const view = renderGit(worktreeChat, {
    workspaceGetRepoConfig: async () =>
      effectiveRepoConfigSchema.parse({
        workspaceId: "workspace-1",
        workspaceName: "Repo",
        environment: {},
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
        defaultTargetBranch: { branch: "@{upstream}" },
      }),
  });
  try {
    await waitFor(() =>
      expect(view.result.current.targetError).toBe(
        "The repository default target branch is Tracked upstream, which a worktree session cannot use. Choose a target branch.",
      ),
    );
    expect(view.result.current.target).toBeNull();
  } finally {
    view.unmount();
  }
});

test("a target pick saves through the host and updates the cached chat", async () => {
  const requests: unknown[] = [];
  const saved = chat({ branch: "@{upstream}" });
  const view = renderGit(chat(null), {
    workspaceSessionListActive: async () => [chat(null)],
    workspaceSessionSetTargetBranch: async (input) => {
      requests.push(input);
      return saved;
    },
  });
  try {
    await view.queryClient.prefetchQuery(workspaceSessionListQueryOptions("workspace-1", false));
    await act(() => view.result.current.applyTarget({ branch: "@{upstream}" }));
    expect(requests).toEqual([
      { workspaceId: "workspace-1", sessionId: "chat-1", targetBranch: { branch: "@{upstream}" } },
    ]);
    expect(
      view.queryClient.getQueryData<WorkspaceSession[]>(
        workspaceSessionQueryKeys.list("workspace-1", false),
      ),
    ).toEqual([saved]);
  } finally {
    view.unmount();
  }
});

test("a failed target save rejects so the control keeps the previous target", async () => {
  const view = renderGit(chat({ branch: "release" }), {
    workspaceSessionSetTargetBranch: async () => {
      throw new Error("Restore this Workspace Session before changing its target branch.");
    },
  });
  try {
    await expect(view.result.current.applyTarget({ branch: "main" })).rejects.toThrow(
      "Restore this Workspace Session before changing its target branch.",
    );
    expect(view.result.current.target).toEqual({ branch: "release" });
  } finally {
    view.unmount();
  }
});

test("a No project session reads no Git, and its files are ready at once", async () => {
  const record = workspaceSessionRecord("folder", {
    executionTarget: sessionFolderExecutionTarget(),
  });
  const { workspaceId } = UNUSED_NO_PROJECT_WORKSPACE;
  const repo = { workspaceId, runnerId: TEST_RUNNER_ID, repoPath: "" };
  // The test host fails each command without a handler.
  const connection = createTestClientConnection();
  const { result, unmount } = renderHook(
    () => {
      const subject = { kind: "session", record } as const;
      const target = useSessionTarget(workspaceId, subject);
      const git = useWorkspaceSessionGit({
        repo,
        folder: sessionWorkFolder(subject, ""),
        target,
        activeBranch: { name: "main", detached: false },
        isSwitchingBranch: false,
        visibility: VISIBLE_APP,
      });
      return { target, git };
    },
    {
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
  await act(async () => {});
  const { target, git } = result.current;
  expect(target.location).toBe("session_folder");
  expect(git).toMatchObject({
    workingDirectory: "/data/session-folders/chat",
    target: null,
    targetError: null,
    branchError: null,
    branch: { branchReady: true, currentBranch: null },
  });
  expect(connection.queryClient.isFetching()).toBe(0);
  const states = connection.queryClient.getQueryCache().getAll();
  expect(states.every(({ state }) => state.dataUpdateCount + state.errorUpdateCount === 0)).toBe(
    true,
  );
  unmount();
  await connection.dispose();
});
