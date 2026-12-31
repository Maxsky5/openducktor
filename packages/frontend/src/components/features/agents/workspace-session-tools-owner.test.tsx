import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import { expect, mock, test } from "bun:test";
import type { GitWorktreeStatus } from "@openducktor/contracts";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { HostClient } from "@openducktor/host-client";
import { ThemeProvider } from "@/components/layout/theme-provider";
import { SettingsModalProvider } from "@/components/features/settings/settings-modal";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { toLocalChanges } from "@openducktor/frontend-core/test-support/local-changes-fixture";
import {
  type FlatWorkspaceSessionGit,
  workFolderFixture,
  workspaceSessionGitSource,
} from "@/test-utils/workspace-session-git-source";
import { useWorkspaceSessionTools } from "./use-workspace-session-tools";
import { testWorkspaceCheckout } from "@openducktor/frontend-core/test-support/runner-fixture";

setupTestingLibraryFakeTimers();

type ToolsOwnerProps = Omit<Parameters<typeof useWorkspaceSessionTools>[0], "git" | "folder"> &
  FlatWorkspaceSessionGit;

/** Renders the tools as the right panel does: Diffs while selected, Files always mounted. */
function ToolsOwner({
  workingDirectory,
  branchKey,
  currentBranch,
  branchReady,
  target,
  savedTarget,
  targetError,
  retryTarget,
  readBranch,
  ...props
}: ToolsOwnerProps) {
  const { diffsContent, filesContent } = useWorkspaceSessionTools({
    ...props,
    folder: workFolderFixture(workingDirectory ?? "/repo", "worktree"),
    git: workspaceSessionGitSource({
      workingDirectory,
      branchKey,
      currentBranch,
      branchReady,
      target,
      savedTarget,
      targetError,
      retryTarget,
      readBranch,
    }),
  });
  if (!props.isVisible) return null;
  return (
    <>
      {props.isFilesActive ? null : diffsContent}
      {filesContent}
    </>
  );
}

test("returning to a session checks fresh comparison data while its previous read is pending", async () => {
  const pending = Promise.withResolvers<GitWorktreeStatus>();
  let currentBranch = "branch-a";
  let currentFile = "original-a.txt";
  let targetCalls = 0;
  const status = (target: string, scope: "target" | "uncommitted"): GitWorktreeStatus => ({
    currentBranch: { name: currentBranch, detached: false },
    fileStatuses: [],
    fileDiffs:
      scope === "target"
        ? [
            {
              file: currentFile,
              type: "modified",
              additions: 1,
              deletions: 0,
              diff: "@@ -1 +1 @@\n-before\n+after\n",
            },
          ]
        : [],
    targetAheadBehind: { ahead: currentFile === "original-a.txt" ? 9 : 1, behind: 0 },
    upstreamAheadBehind: { outcome: "tracking", ahead: 0, behind: 0 },
    snapshot: {
      effectiveWorkingDir: "/repo",
      targetBranch: target,
      diffScope: scope,
      observedAtMs: 1,
      hashVersion: 1,
      statusHash: currentFile,
      diffHash: currentFile,
    },
  });
  const oldStatus = status("refs/heads/main", "target");
  const toolsHost: Partial<HostClient> = {
    gitGetBranches: async () => [],
    gitGetComparisonTarget: async () => ({ kind: "available", reference: "refs/heads/main" }),
    gitGetWorktreeStatus: async (_repo, target, scope = "uncommitted") => {
      if (scope === "target" && ++targetCalls === 1) return pending.promise;
      return status(target, scope);
    },
    gitGetLocalChanges: async () => toLocalChanges(status("HEAD", "uncommitted")),
  };
  const args: ToolsOwnerProps = {
    isVisible: true,
    checkout: testWorkspaceCheckout("/repo", "workspace"),
    workspaceSession: { workspaceId: "workspace", sessionId: "session-a" },
    workingDirectory: "/repo",
    allowUpstream: false,
    branchKey: "branch-a",
    branchReady: true,
    currentBranch: { name: "feature", detached: false },
    target: { branch: "main" },
    savedTarget: { branch: "main" },
    targetError: null,
    applyTarget: async () => {},
    retryTarget: async () => {},
    readBranch: async () => currentBranch,
    isFilesActive: false,
    onSelectFile: () => {},
  };
  const connection = createTestClientConnection({ client: toolsHost });
  const queryClient = connection.queryClient;
  queryClient.setQueryData(
    settingsSnapshotQueryOptions().queryKey,
    createSettingsSnapshotFixture(),
  );
  const panel = (props: typeof args) => (
    <ClientConnectionProvider connection={connection}>
      <ThemeProvider>
        <SettingsModalProvider>
          <ToolsOwner {...props} />
        </SettingsModalProvider>
      </ThemeProvider>
    </ClientConnectionProvider>
  );
  const view = await act(async () => render(panel(args)));
  try {
    await waitFor(() => expect(targetCalls).toBe(1));
    currentBranch = "branch-b";
    currentFile = "session-b.txt";
    await act(async () => {
      view.rerender(
        panel({
          ...args,
          workspaceSession: { workspaceId: "workspace", sessionId: "session-b" },
          branchKey: currentBranch,
        }),
      );
    });
    await waitFor(() => expect(targetCalls).toBe(2));
    currentBranch = "branch-a";
    currentFile = "fresh-a.txt";
    await act(async () => view.rerender(panel(args)));
    await waitFor(() => expect(targetCalls).toBe(3));
    await waitFor(() =>
      expect(
        screen.getByTestId("agent-studio-git-diff-scope-target").hasAttribute("disabled"),
      ).toBe(false),
    );
    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId("agent-studio-git-diff-scope-target"), { button: 0 });
    });
    await waitFor(() => expect(screen.getByText("fresh-a.txt")).toBeDefined());
    await act(async () => {
      pending.resolve(oldStatus);
      await pending.promise;
    });
    expect(screen.queryByText("original-a.txt")).toBeNull();
    expect(screen.getByText("fresh-a.txt")).toBeDefined();
    expect(targetCalls).toBe(3);
  } finally {
    pending.resolve(oldStatus);
    view.unmount();
    queryClient.clear();
  }
});

test("keeps a rebase lock and captured target while the panel closes and reopens", async () => {
  const pending = Promise.withResolvers<{
    outcome: "rebased";
    conflictedFiles: string[];
    output: string;
  }>();
  const rebase = mock(async () => pending.promise);
  const status = (target: string, scope: "target" | "uncommitted"): GitWorktreeStatus => ({
    currentBranch: { name: "feature", detached: false },
    fileStatuses: [],
    fileDiffs: [],
    targetAheadBehind: { ahead: 0, behind: 3 },
    upstreamAheadBehind: { outcome: "tracking", ahead: 0, behind: 0 },
    snapshot: {
      effectiveWorkingDir: "/repo/a",
      targetBranch: target,
      diffScope: scope,
      observedAtMs: 1,
      hashVersion: 1,
      statusHash: "0123456789abcdef",
      diffHash: "fedcba9876543210",
    },
  });
  const toolsHost: Partial<HostClient> = {
    gitGetComparisonTarget: async (_repo, _dir, target) => ({
      kind: "available",
      reference: `refs/heads/${target.branch}`,
    }),
    gitGetWorktreeStatus: async (_repo, target, scope = "uncommitted") => status(target, scope),
    gitGetLocalChanges: async () => toLocalChanges(status("HEAD", "uncommitted")),
    gitGetBranches: async () => [],
    gitRebaseBranch: rebase,
  };
  const connection = createTestClientConnection({ client: toolsHost });
  const queryClient = connection.queryClient;
  const panel = (isOpen: boolean, target = "release") => (
    <ClientConnectionProvider connection={connection}>
      <ThemeProvider>
        <SettingsModalProvider>
          <ToolsOwner
            isVisible={isOpen}
            checkout={testWorkspaceCheckout("/repo", "workspace")}
            workspaceSession={{ workspaceId: "workspace", sessionId: "session" }}
            workingDirectory="/repo/a"
            allowUpstream={false}
            currentBranch={{ name: "feature", detached: false }}
            branchKey="feature"
            branchReady={true}
            target={{ branch: target }}
            savedTarget={{ branch: target }}
            targetError={null}
            applyTarget={async () => {}}
            retryTarget={async () => {}}
            readBranch={async () => "feature"}
            isFilesActive={false}
            onSelectFile={() => {}}
          />
        </SettingsModalProvider>
      </ThemeProvider>
    </ClientConnectionProvider>
  );
  const rendered = await act(async () => render(panel(true)));
  try {
    await waitFor(() =>
      expect(screen.getByTestId("agent-studio-git-rebase-button").hasAttribute("disabled")).toBe(
        false,
      ),
    );
    await act(async () => fireEvent.click(screen.getByTestId("agent-studio-git-rebase-button")));
    expect(rebase).toHaveBeenCalledWith(
      {
        ...testWorkspaceCheckout("/repo", "workspace"),
        gitChatOwner: { workspaceId: "workspace", sessionId: "session" },
      },
      "refs/heads/release",
      "/repo/a",
    );
    await act(async () => rendered.rerender(panel(false, "next")));
    expect(screen.queryByTestId("agent-studio-git-rebase-button")).toBeNull();
    await act(async () => rendered.rerender(panel(true, "next")));
    await waitFor(() =>
      expect(screen.getByTestId("agent-studio-git-target-branch").textContent).toContain("next"),
    );
    expect(screen.getByTestId("agent-studio-git-rebase-button").hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(screen.getByTestId("agent-studio-git-rebase-button"));
    expect(rebase).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ outcome: "rebased", conflictedFiles: [], output: "" });
      await pending.promise;
    });
    await waitFor(() =>
      expect(screen.getByTestId("agent-studio-git-rebase-button").hasAttribute("disabled")).toBe(
        false,
      ),
    );
  } finally {
    rendered.unmount();
    queryClient.clear();
  }
});

test.each(["session", "directory", "branch"] as const)(
  "scopes a pending Git confirmation when its %s changes",
  async (change) => {
    const status = (workingDir = "/repo/a"): GitWorktreeStatus => ({
      currentBranch: { name: "feature", detached: false },
      fileStatuses: [],
      fileDiffs: [],
      targetAheadBehind: { ahead: 0, behind: 0 },
      upstreamAheadBehind: { outcome: "tracking", ahead: 2, behind: 3 },
      snapshot: {
        effectiveWorkingDir: workingDir,
        targetBranch: "origin/main",
        diffScope: "uncommitted",
        observedAtMs: 1,
        hashVersion: 1,
        statusHash: "0123456789abcdef",
        diffHash: "fedcba9876543210",
      },
    });
    const pull = mock(async () => ({
      outcome: "up_to_date" as const,
      conflictedFiles: [],
      output: "",
    }));
    const toolsHost: Partial<HostClient> = {
      gitGetComparisonTarget: async () => ({ kind: "available", reference: "origin/main" }),
      gitGetWorktreeStatus: async (_workspace, _target, _scope, workingDir) => status(workingDir),
      gitGetLocalChanges: async (_workspace, workingDir) => toLocalChanges(status(workingDir)),
      gitGetBranches: async () => [],
      gitPullBranch: pull,
    };
    const connection = createTestClientConnection({ client: toolsHost });
    const queryClient = connection.queryClient;
    queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture(),
    );
    const panel = (
      sessionId: string,
      workingDirectory: string,
      branchKey: string,
      activeTab: "diffs" | "files" = "diffs",
      isVisible = true,
    ) => (
      <ClientConnectionProvider connection={connection}>
        <ThemeProvider>
          <SettingsModalProvider>
            <ToolsOwner
              isVisible={isVisible}
              applyTarget={async () => {}}
              checkout={testWorkspaceCheckout("/repo", "workspace")}
              workspaceSession={{ workspaceId: "workspace", sessionId: sessionId }}
              workingDirectory={workingDirectory}
              allowUpstream={false}
              currentBranch={{ name: branchKey, detached: false }}
              branchKey={branchKey}
              branchReady={true}
              target={{ branch: "main", remote: "origin" }}
              savedTarget={{ branch: "main", remote: "origin" }}
              targetError={null}
              retryTarget={async () => {}}
              readBranch={async () => branchKey}
              isFilesActive={activeTab === "files"}
              onSelectFile={() => {}}
            />
          </SettingsModalProvider>
        </ThemeProvider>
      </ClientConnectionProvider>
    );
    const rendered = await act(async () => render(panel("session-a", "/repo/a", "branch:feature")));
    try {
      await waitFor(() =>
        expect(screen.getByTestId("agent-studio-git-pull-button").hasAttribute("disabled")).toBe(
          false,
        ),
      );
      await act(async () => {
        fireEvent.click(screen.getByTestId("agent-studio-git-pull-button"));
      });
      expect(screen.getByRole("dialog", { name: "Confirm pull with rebase" })).toBeTruthy();
      await act(async () =>
        rendered.rerender(panel("session-a", "/repo/a", "branch:feature", "files")),
      );
      await act(async () => rendered.rerender(panel("session-a", "/repo/a", "branch:feature")));
      expect(Boolean(screen.queryByRole("dialog", { name: "Confirm pull with rebase" }))).toBe(
        true,
      );
      await act(async () =>
        rendered.rerender(panel("session-a", "/repo/a", "branch:feature", "diffs", false)),
      );
      expect(screen.queryByRole("dialog", { name: "Confirm pull with rebase" })).toBeNull();
      await act(async () => rendered.rerender(panel("session-a", "/repo/a", "branch:feature")));
      expect(screen.getByRole("dialog", { name: "Confirm pull with rebase" })).toBeTruthy();
      const nextSession = change === "session" ? "session-b" : "session-a";
      const nextDirectory = change === "directory" ? "/repo/b" : "/repo/a";
      const nextBranchKey = change === "branch" ? "branch:other" : "branch:feature";
      await act(async () => rendered.rerender(panel(nextSession, nextDirectory, nextBranchKey)));
      expect(screen.queryByRole("dialog", { name: "Confirm pull with rebase" })).toBeNull();
      expect(pull).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(screen.getByTestId("agent-studio-git-pull-button").hasAttribute("disabled")).toBe(
          false,
        ),
      );
      await act(async () => {
        fireEvent.click(screen.getByTestId("agent-studio-git-pull-button"));
      });
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Pull with rebase" })),
      );
      expect(pull).toHaveBeenCalledWith(
        {
          ...testWorkspaceCheckout("/repo", "workspace"),
          gitChatOwner: { workspaceId: "workspace", sessionId: nextSession },
        },
        nextDirectory,
      );
    } finally {
      await act(async () => {
        rendered.unmount();
        await queryClient.cancelQueries();
        queryClient.clear();
      });
    }
  },
  // Eight full panel renders and two dialogs take more than 1 s when other test runs load the CPU.
  3000,
);
