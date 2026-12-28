import { describe, expect, mock, test } from "bun:test";
import type { GitFileDiff, GitHistoryPage, GitHistoryPageRequest } from "@openducktor/contracts";
import {
  fireEvent,
  type RenderResult,
  render as renderWithoutProviders,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { act, createElement } from "react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import type { GitChangeIntent, GitCommitMode } from "@openducktor/frontend-core/git/contracts";
import { QueryProvider } from "@/test-utils/query-provider";
import { isApplePlatform } from "@/lib/device-platform";
import { AgentStudioGitPanel, type AgentStudioGitPanelModel } from "./agent-studio-git-panel";
import {
  baseModel,
  flush,
  type PanelModelInput,
  render,
  renderAgentStudioGitPanelElement,
  renderPanel,
  renderPanelModel,
  rerenderPanel,
  setupAgentStudioGitPanelTests,
  toFileDiff,
  toGitConflict,
} from "./agent-studio-git-panel.test-support";
import {
  TEST_RUNNER_ID,
  testRunnerWorkspace,
  testWorkspaceCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";

describe("AgentStudioGitPanel", () => {
  setupAgentStudioGitPanelTests();

  test("opens a new Git context on Branch changes", () => {
    // baseModel seeds a tab choice for its context. Use a fresh context to test the default.
    const model = { ...baseModel(), worktreePath: "/tmp/default-tab-worktree" };
    render(createElement(AgentStudioGitPanel, { model }));

    expect(screen.getByRole("tab", { name: /Branch changes/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(
      screen.getByRole("tab", { name: /Uncommitted changes/ }).getAttribute("aria-selected"),
    ).toBe("false");
    expect(screen.queryByTestId("agent-studio-git-commit-message-input")).toBeNull();
  });

  test("keeps refresh failures in the affected view", async () => {
    const error = "Could not read the selected file.";
    const refresh = mock(async () => {
      throw new Error(error);
    });
    render(createElement(AgentStudioGitPanel, { model: baseModel({ refresh, error }) }));

    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-refresh-button"));
      await flush();
    });

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText(error)).toBeDefined();
    expect(screen.getByTestId("agent-studio-git-refresh-button")).toBeDefined();
  });

  test("names the rebase target with the label of the target chip, not its reference", async () => {
    await renderPanel({
      comparisonReference: "refs/remotes/origin/main",
      fileStatuses: [],
      uncommittedFileCount: 0,
    });

    const rebase = screen.getByTestId("agent-studio-git-rebase-button");
    const description = document.getElementById(rebase.getAttribute("aria-describedby") ?? "");
    expect(description?.textContent).toBe("Rebase onto target (1 behind): origin/main");
  });

  test("renders branch context labels and git action controls", async () => {
    const refresh = mock(async () => {});
    await renderPanel({ refresh });

    expect(screen.getByTestId("agent-studio-git-current-branch").textContent).toContain(
      "feature/task-11",
    );
    expect(screen.getByTestId("agent-studio-git-target-branch").textContent).toContain(
      "origin/main",
    );

    expect(screen.getByTestId("agent-studio-git-refresh-button")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-rebase-button")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-pull-button")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-push-button")).toBeTruthy();
    const targetAheadCount = screen.getByTestId("agent-studio-git-target-ahead-count");
    expect(targetAheadCount.textContent).toBe("2");
    expect(screen.queryByTestId("agent-studio-git-commit-message-input")).toBeNull();
    expect(screen.queryByTestId("agent-studio-git-commit-submit-button")).toBeNull();
    expect(screen.getByTestId("agent-studio-git-diff-scope-uncommitted").textContent).toContain(
      "Uncommitted changes",
    );
    expect(screen.getByTestId("agent-studio-git-diff-scope-target").textContent).toContain(
      "Branch changes",
    );
    expect(document.body.textContent).not.toContain("/tmp/worktree");

    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-refresh-button"));
      fireEvent.mouseDown(screen.getByTestId("agent-studio-git-diff-scope-uncommitted"), {
        button: 0,
      });
      await flush();
    });

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId("agent-studio-git-diff-scope-uncommitted").getAttribute("aria-selected"),
    ).toBe("true");
  });

  test("keeps loaded empty state visible while refreshing in the background", async () => {
    await renderPanel({
      diffScope: "uncommitted",
      fileDiffs: [],
      fileStatuses: [],
      uncommittedFileCount: 0,
      isLoading: true,
    });

    expect(document.body.textContent).toContain("No changes detected");
    expect(document.body.textContent).not.toContain("Scanning for changes...");
    expect(screen.getByTestId("agent-studio-git-refresh-button").innerHTML).toContain(
      "animate-spin",
    );
  });

  test("shows a task without a worktree as a normal state on each tab", () => {
    const model = baseModel({
      worktreeMissing: true,
      branch: null,
      branchKnown: false,
      comparisonUnavailableReason: "The selected working directory is unavailable.",
    });
    render(createElement(AgentStudioGitPanel, { model }));
    expect(screen.getByTestId("agent-studio-git-current-branch").textContent).toBe("No branch yet");
    for (const tab of screen.getAllByRole("tab")) {
      fireEvent.mouseDown(tab, { button: 0 });
      expect(screen.getByText("No worktree yet")).toBeDefined();
      expect(screen.getByText("The first session of this task creates it.")).toBeDefined();
    }
    expect(screen.queryByText("The selected working directory is unavailable.")).toBeNull();
  });

  test("shows an invalid task target branch banner without falling back to a repo target label", async () => {
    await renderPanel({
      targetBranch: "Invalid task target branch",
      error:
        "Invalid openducktor.targetBranch metadata: missing field `branch`. Fix the saved task metadata or choose a valid target branch again.",
      isGitActionsLocked: true,
      gitActionsLockReason:
        "Invalid openducktor.targetBranch metadata: missing field `branch`. Fix the saved task metadata or choose a valid target branch again.",
      showLockReasonBanner: true,
    });

    expect(screen.getByTestId("agent-studio-git-target-branch").textContent).toContain(
      "Invalid task target branch",
    );
    expect(document.body.textContent).toContain("Invalid openducktor.targetBranch metadata");
  });

  test("enters target branch edit mode and saves the selected branch", async () => {
    const updateTargetBranch = mock(async () => undefined);
    await renderPanel({
      targetBranchOptions: [
        {
          value: "refs/remotes/origin/main",
          label: "origin/main",
        },
        {
          value: "refs/remotes/origin/beta",
          label: "origin/beta",
        },
      ],
      targetBranchSelectionValue: "refs/remotes/origin/main",
      onUpdateTargetBranch: updateTargetBranch,
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("mock-branch-selector"));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("mock-branch-selector"));
      await flush();
    });
    expect(updateTargetBranch).toHaveBeenCalledWith("refs/remotes/origin/beta");
  });

  test("renders and triggers the detect PR button when the action is available", async () => {
    const onDetectPullRequest = mock(async () => {});
    await renderPanel({
      onDetectPullRequest,
    });

    const detectButton = screen.getByTestId("agent-studio-git-detect-pr-button");
    expect(detectButton.textContent).toContain("Detect PR");

    await act(async () => {
      fireEvent.click(detectButton);
      await flush();
    });

    expect(onDetectPullRequest).toHaveBeenCalledTimes(1);
  });

  test("omits the detect PR button when no detection action is provided", async () => {
    await renderPanel();

    expect(screen.queryByTestId("agent-studio-git-detect-pr-button")).toBeNull();
  });

  test("omits the detect PR button when a pull request is already linked", async () => {
    const onDetectPullRequest = mock(async () => {});
    await renderPanel({
      onDetectPullRequest,
      pullRequest: {
        providerId: "github",
        number: 110,
        url: "https://github.com/openai/openducktor/pull/110",
        state: "open",
        createdAt: "2026-03-12T12:24:09Z",
        updatedAt: "2026-03-12T12:24:09Z",
        lastSyncedAt: undefined,
        mergedAt: undefined,
        closedAt: undefined,
      },
    });

    expect(screen.queryByTestId("agent-studio-git-detect-pr-button")).toBeNull();
  });

  test("shows the repository comparison without a target edit or rebase action", async () => {
    await renderPanel({
      contextMode: "repository",
      diffScope: "uncommitted",
    });

    expect(screen.getAllByTestId("agent-studio-git-current-branch")).toHaveLength(1);
    expect(screen.getAllByTestId("agent-studio-git-target-branch")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Edit target branch" })).toBeNull();
    expect(screen.getAllByTestId("agent-studio-git-target-ahead-count")).toHaveLength(1);
    expect(screen.queryByTestId("agent-studio-git-rebase-button")).toBeNull();
    expect(screen.getByTestId("agent-studio-git-pull-button")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-push-button")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-commit-message-input")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-diff-scope-target").textContent).toContain(
      "Branch changes",
    );
  });

  test("keeps an explicit comparison independent from untracked upstream state", async () => {
    await renderPanel({
      contextMode: "repository",
      diffScope: "target",
      upstreamAheadBehind: { ahead: 0, behind: 0 },
      upstreamStatus: "untracked",
      fileDiffs: [],
    });

    expect(document.body.textContent).toContain("No changes against origin/main");
    expect(screen.getByTestId("agent-studio-git-pull-button").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("agent-studio-git-push-button").hasAttribute("disabled")).toBe(false);
  });

  test("enforces disabled safety states for rebase and commit controls", async () => {
    const stagedFile = {
      fileStatuses: [{ path: "src/a.ts", staged: true, status: "modified" }],
      fileDiffs: [toFileDiff("src/a.ts")],
    };

    const view = await renderPanel({
      branch: null,
      diffScope: "uncommitted",
      fileStatuses: [],
    });

    expect(screen.getByTestId("agent-studio-git-rebase-button").hasAttribute("disabled")).toBe(
      true,
    );
    expect(
      screen.getByTestId("agent-studio-git-commit-submit-button").hasAttribute("disabled"),
    ).toBe(true);

    await rerenderPanel(
      view,
      baseModel({ ...stagedFile, isPushing: true, diffScope: "uncommitted" }),
    );
    expect(screen.getByTestId("agent-studio-git-rebase-button").hasAttribute("disabled")).toBe(
      true,
    );
    await act(async () => {
      fireEvent.change(screen.getByTestId("agent-studio-git-commit-message-input"), {
        target: { value: "feat: commit staged files" },
      });
      await flush();
    });
    expect(
      screen.getByTestId("agent-studio-git-commit-submit-button").hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByTestId("agent-studio-git-commit-hint").textContent).toBe(
      "Wait for the push to finish.",
    );

    await rerenderPanel(view, baseModel({ ...stagedFile, diffScope: "uncommitted" }));
    expect(
      screen.getByTestId("agent-studio-git-commit-submit-button").hasAttribute("disabled"),
    ).toBe(false);
  });

  test("switches diff scope and validates the commit message", async () => {
    const commit = mock(async (_mode: GitCommitMode, _message: string) => true);
    const model = baseModel({
      diffScope: "target",
      commit,
      fileStatuses: [{ path: "src/a.ts", staged: true, status: "modified" }],
      fileDiffs: [toFileDiff("src/a.ts")],
      commitError: "",
    });

    await renderPanelModel(model);

    expect(screen.queryByTestId("agent-studio-git-commit-message-input")).toBeNull();
    expect(screen.queryByTestId("agent-studio-git-commit-submit-button")).toBeNull();

    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId("agent-studio-git-diff-scope-uncommitted"), {
        button: 0,
      });
      await flush();
    });
    expect(
      screen.getByTestId("agent-studio-git-diff-scope-uncommitted").getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getAllByTestId("agent-studio-git-commit-message-input")).toHaveLength(1);

    const messageInput = screen.getByTestId("agent-studio-git-commit-message-input");
    const submitButton = screen.getByTestId("agent-studio-git-commit-submit-button");

    expect(submitButton.hasAttribute("disabled")).toBe(true);

    await act(async () => {
      fireEvent.change(messageInput, { target: { value: "   " } });
      await flush();
    });
    expect(submitButton.hasAttribute("disabled")).toBe(true);

    await act(async () => {
      fireEvent.change(messageInput, { target: { value: "  chore: tidy git flow  " } });
      await flush();
    });
    const messageInputAfterTyping = screen.getByTestId("agent-studio-git-commit-message-input");
    expect(messageInputAfterTyping).toHaveProperty("value", "  chore: tidy git flow  ");

    const submitButtonAfterTyping = screen.getByTestId("agent-studio-git-commit-submit-button");
    expect(submitButtonAfterTyping.hasAttribute("disabled")).toBe(false);

    await act(async () => {
      fireEvent.click(submitButtonAfterTyping);
      await flush();
    });
    expect(commit).toHaveBeenCalledWith("staged", "  chore: tidy git flow  ");
    const commitInputAfterSubmit = screen.getByTestId("agent-studio-git-commit-message-input");
    expect(commitInputAfterSubmit).toHaveProperty("value", "");
    expect(
      screen.getByTestId("agent-studio-git-commit-submit-button").hasAttribute("disabled"),
    ).toBe(true);

    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId("agent-studio-git-diff-scope-target"), { button: 0 });
      await flush();
    });
    expect(
      screen.getByTestId("agent-studio-git-diff-scope-target").getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.queryByTestId("agent-studio-git-commit-message-input")).toBeNull();
  });

  test("keeps Branch changes selected while its comparison loads, fails, and recovers", async () => {
    const model = (overrides: PanelModelInput) =>
      baseModel({
        diffScope: "uncommitted",
        comparisonReference: null,
        fileStatuses: [{ path: "src/a.ts", staged: false, status: "M" }],
        ...overrides,
      });
    const branchTab = () => screen.getByTestId("agent-studio-git-diff-scope-target");
    const view = await renderPanelModel(
      model({
        comparisonPending: true,
        loadedScopesByScope: { target: false, uncommitted: true },
      }),
    );

    await act(async () => {
      fireEvent.mouseDown(branchTab(), { button: 0 });
      await flush();
    });
    expect(branchTab().getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Checking changes against origin/main...")).toBeTruthy();

    const reason = "Comparison branch origin/main is unavailable.";
    await rerenderPanel(
      view,
      model({ comparisonPending: false, comparisonUnavailableReason: reason, error: reason }),
    );
    expect(branchTab().getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Branch changes are unavailable")).toBeTruthy();

    await rerenderPanel(
      view,
      model({
        comparisonPending: false,
        comparisonReference: "origin/main",
        fileDiffs: [toFileDiff("src/a.ts")],
      }),
    );
    expect(branchTab().getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText("Branch changes are unavailable")).toBeNull();
  });

  test("expands and collapses a diff entry without mutating selected-file state", async () => {
    await renderPanel({
      fileDiffs: [toFileDiff("src/a.ts")],
    });

    const diffButton = screen.getByTestId("agent-studio-git-file-toggle-button");

    await act(async () => {
      fireEvent.click(diffButton);
      await flush();
    });
    expect(screen.getAllByTestId("mock-pierre-diff-viewer")).toHaveLength(1);

    await act(async () => {
      fireEvent.click(diffButton);
      await flush();
    });
    expect(screen.getAllByTestId("mock-pierre-diff-viewer")).toHaveLength(1);
    expect(screen.getByTestId("mock-pierre-diff-viewer").closest(".hidden")).not.toBeNull();
  });

  test("handles rapid consecutive file toggles without stale expansion state", async () => {
    await renderPanel({
      fileDiffs: [toFileDiff("src/a.ts")],
    });

    const diffButton = screen.getByTestId("agent-studio-git-file-toggle-button");

    await act(async () => {
      fireEvent.click(diffButton);
      fireEvent.click(diffButton);
      await flush();
    });

    expect(screen.queryByTestId("mock-pierre-diff-viewer")).toBeNull();
  });

  test("disables commit/push/rebase controls during detached branch and action in-flight", async () => {
    const commit = mock(async (_mode: GitCommitMode, _message: string) => true);
    const detachedModel = (overrides: Partial<AgentStudioGitPanelModel> = {}) =>
      baseModel({
        branch: null,
        diffScope: "uncommitted",
        commit,
        fileStatuses: [{ path: "src/a.ts", staged: true, status: "modified" }],
        fileDiffs: [toFileDiff("src/a.ts")],
        ...overrides,
      });

    const view = await renderPanelModel(detachedModel());

    const refreshButton = screen.getByTestId("agent-studio-git-refresh-button");
    const commitInput = screen.getByTestId("agent-studio-git-commit-message-input");
    const commitSubmit = screen.getByTestId("agent-studio-git-commit-submit-button");
    const rebaseButton = screen.getByTestId("agent-studio-git-rebase-button");
    const pullButton = screen.getByTestId("agent-studio-git-pull-button");
    const pushButton = screen.getByTestId("agent-studio-git-push-button");

    expect(rebaseButton.hasAttribute("disabled")).toBe(true);
    expect(pullButton.hasAttribute("disabled")).toBe(true);
    expect(pushButton.hasAttribute("disabled")).toBe(true);
    expect(refreshButton.hasAttribute("disabled")).toBe(false);

    await act(async () => {
      fireEvent.change(commitInput, { target: { value: "fix: handle detached head" } });
      await flush();
    });
    await act(async () => {
      fireEvent.click(commitSubmit);
      await flush();
    });
    expect(commit).toHaveBeenCalledWith("staged", "fix: handle detached head");

    await rerenderPanel(view, detachedModel({ isCommitting: true, committingMode: "staged" }));

    expect(commitInput.hasAttribute("disabled")).toBe(true);
    expect(commitSubmit.hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("agent-studio-git-commit-status").textContent).toBe(
      "Committing staged changes",
    );

    await rerenderPanel(view, detachedModel({ isCommitting: true, committingMode: "all" }));
    expect(screen.getByTestId("agent-studio-git-commit-status").textContent).toBe(
      "Committing all changes",
    );
    expect(commitSubmit.hasAttribute("disabled")).toBe(true);
    expect(rebaseButton.hasAttribute("disabled")).toBe(true);
    expect(pullButton.hasAttribute("disabled")).toBe(true);
    expect(pushButton.hasAttribute("disabled")).toBe(true);
    expect(refreshButton.hasAttribute("disabled")).toBe(true);
  });

  test("disables push when the branch is already up to date with upstream", async () => {
    await renderPanel({
      fileStatuses: [],
      uncommittedFileCount: 0,
      upstreamAheadBehind: { ahead: 0, behind: 0 },
    });

    const pushButton = screen.getByTestId("agent-studio-git-push-button");
    expect(pushButton.hasAttribute("disabled")).toBe(true);
    expect(document.body.textContent).toContain("Branch is up to date with upstream");
    expect(screen.queryByTestId("agent-studio-git-ahead-count")).toBeNull();
  });

  test("uses a loader icon while pushing", async () => {
    await renderPanel({
      isPushing: true,
    });

    const pushButton = screen.getByTestId("agent-studio-git-push-button");
    expect(pushButton.querySelector("svg.animate-spin")).toBeTruthy();
  });

  test("shows upstream behind count and keeps normal push available", async () => {
    await renderPanel({
      upstreamAheadBehind: { ahead: 4, behind: 3 },
      fileStatuses: [],
    });

    expect(screen.getByTestId("agent-studio-git-upstream-behind-count").textContent).toContain("3");
    expect(document.body.textContent).toContain(
      "Pull with rebase (3 behind; 4 local commits will be rewritten)",
    );
    expect(document.body.textContent).toContain(
      "Push branch (3 behind; confirmation may be required)",
    );
    expect(screen.getByTestId("agent-studio-git-push-button").hasAttribute("disabled")).toBe(false);
  });

  test("disables pull with uncommitted changes and explains why", async () => {
    await renderPanel({
      upstreamAheadBehind: { ahead: 0, behind: 2 },
      fileStatuses: [{ path: "src/dirty.ts", staged: false, status: "M" }],
    });

    const pullButton = screen.getByTestId("agent-studio-git-pull-button");
    const pushButton = screen.getByTestId("agent-studio-git-push-button");
    expect(pullButton.hasAttribute("disabled")).toBe(true);
    expect(pullButton.className).toContain("disabled:pointer-events-auto");
    expect(pullButton.className).toContain("disabled:cursor-not-allowed");
    expect(pushButton.hasAttribute("disabled")).toBe(false);
    expect(document.body.textContent).toContain("Commit or stash changes before pulling");
    expect(document.body.textContent).toContain(
      "Push branch (2 behind; confirmation may be required)",
    );
  });

  test("disables rebase with uncommitted changes and explains why", async () => {
    await renderPanel({
      commitsAheadBehind: { ahead: 0, behind: 2 },
      fileStatuses: [{ path: "src/dirty.ts", staged: false, status: "M" }],
    });

    const rebaseButton = screen.getByTestId("agent-studio-git-rebase-button");
    expect(rebaseButton.hasAttribute("disabled")).toBe(true);
    expect(document.body.textContent).toContain("Commit or stash changes before rebasing");
  });

  test("hides the generic lock banner when the conflict strip is already visible", async () => {
    await renderPanel({
      isGitActionsLocked: true,
      gitActionsLockReason: "Git actions are disabled while the Builder session is working.",
      askBuilderToResolveGitConflict: async () => {},
      gitConflict: toGitConflict({ conflictedFiles: ["src/main.ts", "src/routes.ts"] }),
      pendingForcePush: {
        remote: "origin",
        branch: "feature/task-11",
        output: "non-fast-forward",
        repo: testRunnerWorkspace(),
        workingDir: "/tmp/worktree",
      },
      pendingPullRebase: {
        branch: "feature/task-11",
        localAhead: 2,
        upstreamBehind: 1,
      },
    });

    expect(screen.queryByTestId("agent-studio-git-lock-reason")).toBeNull();
    expect(screen.getByTestId("agent-studio-git-conflict-strip")).toBeTruthy();
    const conflictCountBadge = screen.getByTestId("agent-studio-git-conflict-count-badge");
    expect(conflictCountBadge.textContent).toContain("2 conflicted files");
    expect(screen.getByTestId("agent-studio-git-view-conflict-details-button")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-abort-conflict-strip-button")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-ask-builder-conflict-strip-button")).toBeTruthy();
    expect(screen.queryByTestId("agent-studio-git-conflict-modal")).toBeNull();
    expect(screen.getByTestId("agent-studio-git-force-push-modal")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-confirm-force-push-button")).toBeTruthy();
    const safetyNote = screen.getByTestId("agent-studio-git-force-push-safety-note");
    expect([...safetyNote.querySelectorAll("code")].map((code) => code.textContent)).toEqual([
      "--force-with-lease",
      "--force",
    ]);
    expect(safetyNote.textContent).toContain("fails instead of overwriting their work");
    expect(screen.getByTestId("agent-studio-git-pull-rebase-modal")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-confirm-pull-rebase-button")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-pull-rebase-safety-note").textContent).toContain(
      "This will replay 2 local commits on top of 1 upstream commit",
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-view-conflict-details-button"));
      await flush();
    });

    expect(screen.getByTestId("agent-studio-git-conflict-modal")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-abort-conflict-button")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-ask-builder-conflict-button")).toBeTruthy();
  });

  test("hides the generic lock banner when builder locking is tooltip-only", async () => {
    await renderPanel({
      isGitActionsLocked: true,
      showLockReasonBanner: false,
      gitActionsLockReason: "Git actions are disabled while the Builder session is working.",
    });

    expect(screen.queryByTestId("agent-studio-git-lock-reason")).toBeNull();
    expect(document.body.textContent).toContain("Builder session is working");
  });

  test("renders the generic lock banner when explicitly requested", async () => {
    await renderPanel({
      isGitActionsLocked: true,
      showLockReasonBanner: true,
      gitActionsLockReason: "Git actions are temporarily disabled.",
    });

    expect(screen.getByTestId("agent-studio-git-lock-reason").textContent).toContain(
      "temporarily disabled",
    );
  });

  test("renders persisted pull-rebase conflicts in the strip without auto-opening the modal", async () => {
    await renderPanel({
      gitConflict: toGitConflict({
        operation: "pull_rebase",
        targetBranch: "tracked upstream branch",
      }),
    });

    expect(screen.getByTestId("agent-studio-git-conflict-strip").textContent).toContain(
      "Pull with rebase in progress",
    );
    expect(screen.queryByTestId("agent-studio-git-conflict-modal")).toBeNull();
    expect(document.body.textContent).toContain("tracked upstream branch");

    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-view-conflict-details-button"));
      await flush();
    });

    expect(screen.getByTestId("agent-studio-git-conflict-modal").textContent).toContain(
      "Pull with rebase conflict detected",
    );
  });

  test("keeps abort available without Builder actions in a workspace conflict", async () => {
    const abort = mock(async () => {});
    await renderPanel({
      abortGitConflict: abort,
      gitConflict: toGitConflict({
        operation: "pull_rebase",
        currentBranch: "feature/workspace",
        targetBranch: "tracked upstream branch",
      }),
    });

    expect(screen.queryByTestId("agent-studio-git-ask-builder-conflict-strip-button")).toBeNull();
    expect(
      screen.getByTestId("agent-studio-git-abort-conflict-strip-button").hasAttribute("disabled"),
    ).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-abort-conflict-strip-button"));
      fireEvent.click(screen.getByTestId("agent-studio-git-view-conflict-details-button"));
      await flush();
    });

    const dialog = screen.getByTestId("agent-studio-git-conflict-modal");
    expect(screen.queryByTestId("agent-studio-git-ask-builder-conflict-button")).toBeNull();
    expect(dialog.textContent).not.toContain("Builder");
    expect(dialog.textContent).toContain("Abort the git operation.");
    expect(
      screen.getByTestId("agent-studio-git-abort-conflict-button").hasAttribute("disabled"),
    ).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-abort-conflict-button"));
      await flush();
    });
    expect(abort).toHaveBeenCalledTimes(2);
  });

  test("auto-opens the conflict modal only when the controller emits a fresh conflict-open signal", async () => {
    const view = await renderPanel();

    const persistedConflictModel = baseModel({
      gitConflict: toGitConflict(),
    });

    await rerenderPanel(view, persistedConflictModel);

    expect(screen.queryByTestId("agent-studio-git-conflict-modal")).toBeNull();

    const actionConflictModel = baseModel({
      gitConflictAutoOpenNonce: 1,
      gitConflict: toGitConflict(),
    });

    await rerenderPanel(view, actionConflictModel);

    expect(screen.getByTestId("agent-studio-git-conflict-modal")).toBeTruthy();
  });

  test.each([
    ["abort", "abort", "ask-builder", "Aborting..."],
    ["ask_builder", "ask-builder", "abort", "Sending to Builder..."],
  ] as const)(
    "shows the %s loading state and disables both conflict actions while it is pending",
    async (gitConflictAction, busy, other, label) => {
      const view = await renderPanel();
      await rerenderPanel(
        view,
        baseModel({
          askBuilderToResolveGitConflict: async () => {},
          isHandlingGitConflict: true,
          conflictRecipientLabel: "Builder",
          gitConflictAction,
          gitConflictAutoOpenNonce: 1,
          gitConflict: toGitConflict(),
        }),
      );

      const busyButton = screen.getByTestId(`agent-studio-git-${busy}-conflict-button`);
      expect(busyButton.textContent).toContain(label);
      expect(busyButton.hasAttribute("disabled")).toBe(true);
      expect(
        screen.getByTestId(`agent-studio-git-${other}-conflict-button`).hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen.getByTestId(`agent-studio-git-${busy}-conflict-strip-button`).textContent,
      ).toContain(label);
      expect(
        screen
          .getByTestId(`agent-studio-git-${other}-conflict-strip-button`)
          .hasAttribute("disabled"),
      ).toBe(true);
    },
  );

  test("closes the conflict modal before sending the ask-builder action", async () => {
    const askBuilder = mock(async () => {});
    const view = await renderPanel();

    const conflictModel = baseModel({
      conflictRecipientLabel: "Builder",
      askBuilderToResolveGitConflict: askBuilder,
      gitConflictAutoOpenNonce: 1,
      gitConflict: toGitConflict(),
    });

    await rerenderPanel(view, conflictModel);

    expect(screen.getByTestId("agent-studio-git-conflict-modal")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-ask-builder-conflict-strip-button")).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-conflict-modal").textContent).toContain(
      "send the conflict to Builder",
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-ask-builder-conflict-button"));
      await flush();
    });

    expect(askBuilder).toHaveBeenCalledTimes(1);
    expect(
      document.querySelector('[data-testid="agent-studio-git-conflict-modal"][data-state="open"]'),
    ).toBeNull();
  });

  test("shows conflicted files in their own group before the local groups", async () => {
    await renderPanel({
      diffScope: "uncommitted",
      fileDiffs: [toFileDiff("AGENTS.md"), toFileDiff("README.md")],
      fileStatuses: [
        { path: "AGENTS.md", staged: false, status: "unmerged" },
        { path: "README.md", staged: false, status: "modified" },
      ],
    });

    const conflicted = screen.getByTestId("agent-studio-git-group-conflicted");
    const unstaged = screen.getByTestId("agent-studio-git-group-unstaged");
    expect(
      conflicted.compareDocumentPosition(unstaged) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByTestId("agent-studio-git-conflicted-count").textContent).toBe("1");
    expect(conflicted.textContent).toContain("AGENTS.md");
    expect(conflicted.textContent).not.toContain("README.md");
    expect(
      within(conflicted).getAllByTestId("agent-studio-git-file-conflict-indicator"),
    ).toHaveLength(1);
    expect(within(conflicted).queryByTestId("agent-studio-git-stage-file-button")).toBeNull();
    expect(within(conflicted).queryByTestId("agent-studio-git-discard-file-button")).toBeNull();
    expect(unstaged.textContent).toContain("README.md");
    expect(within(unstaged).queryByTestId("agent-studio-git-file-conflict-indicator")).toBeNull();
    expect(within(unstaged).queryByTestId("agent-studio-git-file-conflict-slot")).toBeNull();
    expect(screen.getByTestId("agent-studio-git-commit-hint").textContent).toBe(
      "Resolve the conflicted files before you commit.",
    );
  });

  test("stages and discards a file from its row without toggling the diff", async () => {
    const changeSelection = mock((_intent: GitChangeIntent) => {});
    const model = baseModel({
      diffScope: "uncommitted",
      changeSelection,
      fileDiffs: [toFileDiff("src/main.ts")],
      fileStatuses: [{ path: "src/main.ts", staged: false, status: "modified" }],
    });
    await renderPanelModel(model);

    expect(screen.queryByTestId("agent-studio-git-unstage-file-button")).toBeNull();
    expect(screen.queryByTestId("mock-pierre-diff-viewer")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-stage-file-button"));
      fireEvent.click(screen.getByTestId("agent-studio-git-discard-file-button"));
      await flush();
    });

    expect(changeSelection.mock.calls).toEqual([
      [
        {
          action: "stage",
          group: "unstaged",
          selection: { kind: "file", filePath: "src/main.ts" },
        },
      ],
      [
        {
          action: "discard",
          group: "unstaged",
          selection: { kind: "file", filePath: "src/main.ts" },
        },
      ],
    ]);
    expect(screen.queryByTestId("mock-pierre-diff-viewer")).toBeNull();

    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId("agent-studio-git-diff-scope-target"), { button: 0 });
      await flush();
    });

    expect(screen.getAllByTestId("agent-studio-git-file-toggle-button")).toHaveLength(1);
    expect(screen.queryByTestId("agent-studio-git-stage-file-button")).toBeNull();
    expect(screen.queryByTestId("agent-studio-git-discard-file-button")).toBeNull();
  });

  test("disables Discard for a submodule and keeps Stage", async () => {
    const changeSelection = mock((_intent: GitChangeIntent) => {});
    const submodule: GitFileDiff = {
      file: "vendor/lib",
      type: "submodule",
      additions: 1,
      deletions: 1,
      diff: "diff --git a/vendor/lib b/vendor/lib\nindex aaa..bbb 160000\n--- a/vendor/lib\n+++ b/vendor/lib\n@@ -1 +1 @@\n-Subproject commit aaa\n+Subproject commit bbb\n",
    };
    await renderPanel({
      diffScope: "uncommitted",
      changeSelection,
      fileDiffs: [submodule],
      fileStatuses: [{ path: "vendor/lib", staged: false, status: "modified" }],
    });

    const discard = screen.getByTestId("agent-studio-git-discard-file-button");
    expect(discard.hasAttribute("disabled")).toBe(true);
    expect(discard.getAttribute("title")).toContain("vendor/lib is a submodule.");
    await act(async () => {
      fireEvent.click(discard);
      fireEvent.click(screen.getByTestId("agent-studio-git-stage-file-button"));
      await flush();
    });
    expect(changeSelection.mock.calls).toEqual([
      [{ action: "stage", group: "unstaged", selection: { kind: "file", filePath: "vendor/lib" } }],
    ]);
  });

  test("disables file and group change actions with the change blocker reason", async () => {
    const changeSelection = mock((_intent: GitChangeIntent) => {});
    const reason = "Wait for the Git change to finish.";
    await renderPanel({
      diffScope: "uncommitted",
      changeSelection,
      changeDisabledReason: reason,
      fileDiffs: [toFileDiff("src/main.ts")],
      fileStatuses: [{ path: "src/main.ts", staged: false, status: "modified" }],
    });

    for (const testId of [
      "agent-studio-git-stage-file-button",
      "agent-studio-git-discard-file-button",
      "agent-studio-git-stage-all-button",
    ]) {
      const button = screen.getByTestId(testId);
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(button.getAttribute("title")).toBe(reason);
    }
    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-stage-all-button"));
      await flush();
    });
    expect(changeSelection).not.toHaveBeenCalled();
  });

  test("shows basename-first file paths with the full path in the tooltip", async () => {
    await renderPanel({
      diffScope: "uncommitted",
      fileDiffs: [
        {
          file: "packages/frontend/src/components/features/agents/agent-studio-git-panel/file-diff-entry.tsx",
          type: "modified",
          additions: 3,
          deletions: 1,
          diff: "@@ -1 +1 @@\n-old\n+new\n",
        },
      ],
      fileStatuses: [
        {
          path: "packages/frontend/src/components/features/agents/agent-studio-git-panel/file-diff-entry.tsx",
          staged: false,
          status: "modified",
        },
      ],
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "List view" }));
      await flush();
    });

    const pathNode = screen.getByTestId("agent-studio-git-file-path");

    expect(pathNode.getAttribute("title")).toBe(
      "packages/frontend/src/components/features/agents/agent-studio-git-panel/file-diff-entry.tsx",
    );
    expect(pathNode.textContent).toContain("file-diff-entry.tsx");
    expect(pathNode.textContent).toContain(
      "packages/frontend/src/components/features/agents/agent-studio-git-panel",
    );

    const statsNode = screen.getByTestId("agent-studio-git-file-stats");
    // The icon shows the type of the file, so the letter shows the change.
    expect(statsNode.textContent).toBe("M+3-1");
  });

  test("shows three tabs and opens History without changing the diff scope", async () => {
    const currentTip = "a".repeat(40);
    const targetTip = "b".repeat(40);
    const historyPage: GitHistoryPage = {
      outcome: "page",
      comparison: {
        currentTip,
        targetTip,
        boundaryOids: ["c".repeat(40)],
        aheadBehind: { ahead: 2, behind: 1 },
      },
      commits: [],
      nextOffset: null,
    };
    const readHistory = mock(async (_request: GitHistoryPageRequest) => historyPage);
    // GitHistoryView reads through the host of its connection.
    const connection = createTestClientConnection({ client: { gitGetHistoryPage: readHistory } });
    let view: RenderResult | null = null;
    try {
      await act(async () => {
        view = renderWithoutProviders(
          createElement(
            QueryProvider,
            { connection },
            createElement(AgentStudioGitPanel, {
              model: baseModel({
                diffScope: "uncommitted",
                repo: testWorkspaceCheckout(),
                comparisonReference: "origin/main",
                checkout: { name: "feature/task-11", detached: false },
              }),
            }),
          ),
        );
        await flush();
      });

      expect(screen.getAllByRole("tab").map((tab) => tab.getAttribute("data-testid"))).toEqual([
        "agent-studio-git-diff-scope-uncommitted",
        "agent-studio-git-diff-scope-target",
        "agent-studio-git-tab-history",
      ]);
      const historyTab = screen.getByTestId("agent-studio-git-tab-history");
      expect(historyTab.textContent).toBe("History");

      await act(async () => {
        fireEvent.mouseDown(historyTab, { button: 0 });
        await flush();
      });
      await waitFor(() => screen.getByTestId("agent-studio-git-history"));

      expect(historyTab.getAttribute("aria-selected")).toBe("true");
      expect(readHistory).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        workingDir: "/tmp/worktree",
        targetReference: "origin/main",
        expectedBranch: { name: "feature/task-11", detached: false },
      });
      expect(screen.queryByTestId("agent-studio-git-commit-form")).toBeNull();

      await act(async () => {
        fireEvent.mouseDown(screen.getByTestId("agent-studio-git-diff-scope-uncommitted"), {
          button: 0,
        });
        await flush();
      });
      expect(screen.queryByTestId("agent-studio-git-history")).toBeNull();
      expect(screen.getByTestId("agent-studio-git-commit-form")).toBeDefined();
    } finally {
      await act(async () => {
        view?.unmount();
        await flush();
      });
      await connection.dispose();
    }
  });

  test("commits staged changes with Enter and every change with Cmd or Ctrl and Enter", async () => {
    const commit = mock(async (_mode: GitCommitMode, _message: string) => true);
    await renderPanel({
      diffScope: "uncommitted",
      commit,
      fileStatuses: [
        { path: "src/staged.ts", staged: true, status: "modified" },
        { path: "src/unstaged.ts", staged: false, status: "modified" },
      ],
      fileDiffs: [toFileDiff("src/staged.ts"), toFileDiff("src/unstaged.ts")],
    });
    const input = () => screen.getByTestId("agent-studio-git-commit-message-input");
    const modifier = isApplePlatform() ? "⌘" : "Ctrl";
    expect(screen.getByTestId("agent-studio-git-commit-hint").textContent).toBe(
      `Enter commits 1 staged file. ${modifier}+Enter stages and commits all 2 changed files.`,
    );
    expect(input().getAttribute("placeholder")).toBe(
      `Commit message (${modifier}+Enter commits all)`,
    );

    await act(async () => {
      fireEvent.change(input(), { target: { value: "feat: staged only" } });
      await flush();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-commit-submit-button"));
      await flush();
    });
    expect(commit).toHaveBeenLastCalledWith("staged", "feat: staged only");
    expect(input()).toHaveProperty("value", "");

    await act(async () => {
      fireEvent.change(input(), { target: { value: "feat: from the keyboard" } });
      await flush();
    });
    await act(async () => {
      fireEvent.keyDown(input(), { key: "Enter" });
      await flush();
    });
    expect(commit).toHaveBeenLastCalledWith("staged", "feat: from the keyboard");

    for (const modifierKey of [{ metaKey: true }, { ctrlKey: true }]) {
      await act(async () => {
        fireEvent.change(input(), { target: { value: "feat: everything" } });
        await flush();
      });
      await act(async () => {
        fireEvent.keyDown(input(), { key: "Enter", ...modifierKey });
        await flush();
      });
      expect(commit).toHaveBeenLastCalledWith("all", "feat: everything");
      expect(input()).toHaveProperty("value", "");
    }
    expect(commit).toHaveBeenCalledTimes(4);
  });

  test("does not commit on Enter while an input method composes text", async () => {
    const commit = mock(async (_mode: GitCommitMode, _message: string) => true);
    await renderPanel({
      diffScope: "uncommitted",
      commit,
      fileStatuses: [{ path: "src/staged.ts", staged: true, status: "modified" }],
      fileDiffs: [toFileDiff("src/staged.ts")],
    });
    const input = screen.getByTestId("agent-studio-git-commit-message-input");
    await act(async () => {
      fireEvent.change(input, { target: { value: "feat: 日本" } });
      fireEvent.keyDown(input, { key: "Enter", isComposing: true });
      await flush();
    });
    expect(commit).not.toHaveBeenCalled();
    expect(input).toHaveProperty("value", "feat: 日本");
  });

  test("blocks both commit modes while a conflicted file remains beside a staged file", async () => {
    const commit = mock(async (_mode: GitCommitMode, _message: string) => true);
    await renderPanel({
      diffScope: "uncommitted",
      commit,
      fileStatuses: [
        { path: "src/resolved.ts", staged: true, status: "modified" },
        { path: "src/conflict.ts", staged: false, status: "unmerged" },
      ],
      fileDiffs: [toFileDiff("src/resolved.ts"), toFileDiff("src/conflict.ts")],
    });
    const input = screen.getByTestId("agent-studio-git-commit-message-input");
    await act(async () => {
      fireEvent.change(input, { target: { value: "fix: resolve the merge" } });
      await flush();
    });

    expect(
      screen.getByTestId("agent-studio-git-commit-submit-button").hasAttribute("disabled"),
    ).toBe(true);
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
      await flush();
    });
    expect(commit).not.toHaveBeenCalled();
  });

  test("explains a disabled Commit when nothing is staged and keeps Cmd or Ctrl and Enter available", async () => {
    const commit = mock(async (_mode: GitCommitMode, _message: string) => true);
    await renderPanel({
      diffScope: "uncommitted",
      commit,
      fileStatuses: [{ path: "src/unstaged.ts", staged: false, status: "modified" }],
      fileDiffs: [toFileDiff("src/unstaged.ts")],
    });
    const input = screen.getByTestId("agent-studio-git-commit-message-input");

    await act(async () => {
      fireEvent.change(input, { target: { value: "feat: unstaged work" } });
      await flush();
    });
    expect(
      screen.getByTestId("agent-studio-git-commit-submit-button").hasAttribute("disabled"),
    ).toBe(true);
    const modifier = isApplePlatform() ? "⌘" : "Ctrl";
    expect(screen.getByTestId("agent-studio-git-commit-hint").textContent).toBe(
      `Nothing is staged. ${modifier}+Enter stages and commits all 1 changed file.`,
    );
    // The tooltip of the disabled button tells how to commit.
    fireEvent.pointerMove(screen.getByTestId("agent-studio-git-commit-submit-button"), {
      pointerType: "mouse",
    });
    await waitFor(() =>
      expect(
        screen.getAllByText(
          `Nothing is staged. Stage files, or press ${modifier}+Enter to commit all changes.`,
        ).length,
      ).toBeGreaterThan(0),
    );

    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await flush();
    });
    expect(commit).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
      await flush();
    });
    expect(commit).toHaveBeenCalledWith("all", "feat: unstaged work");
  });

  test("keeps the commit draft across a tab change and a remount", async () => {
    const model = baseModel({
      diffScope: "uncommitted",
      fileStatuses: [{ path: "src/staged.ts", staged: true, status: "modified" }],
      fileDiffs: [toFileDiff("src/staged.ts")],
    });
    let view = await renderPanelModel(model);
    await act(async () => {
      fireEvent.change(screen.getByTestId("agent-studio-git-commit-message-input"), {
        target: { value: "wip: keep this draft" },
      });
      await flush();
    });

    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId("agent-studio-git-diff-scope-target"), { button: 0 });
      await flush();
    });
    expect(screen.queryByTestId("agent-studio-git-commit-message-input")).toBeNull();
    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId("agent-studio-git-diff-scope-uncommitted"), {
        button: 0,
      });
      await flush();
    });
    expect(screen.getByTestId("agent-studio-git-commit-message-input")).toHaveProperty(
      "value",
      "wip: keep this draft",
    );

    await act(async () => {
      view.unmount();
      await flush();
    });
    view = await renderPanelModel(model);
    expect(screen.getByTestId("agent-studio-git-commit-message-input")).toHaveProperty(
      "value",
      "wip: keep this draft",
    );

    await rerenderPanel(view, { ...model, worktreePath: "/tmp/other-worktree" });
    expect(screen.queryByTestId("agent-studio-git-commit-message-input")).toBeNull();
    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId("agent-studio-git-diff-scope-uncommitted"), {
        button: 0,
      });
      await flush();
    });
    expect(screen.getByTestId("agent-studio-git-commit-message-input")).toHaveProperty("value", "");
  });

  test("clears only the submitted draft after a commit", async () => {
    const results: Array<(committed: boolean) => void> = [];
    const commit = mock(
      (_mode: GitCommitMode, _message: string) =>
        new Promise<boolean>((resolve) => {
          results.push(resolve);
        }),
    );
    await renderPanel({
      diffScope: "uncommitted",
      commit,
      fileStatuses: [{ path: "src/staged.ts", staged: true, status: "modified" }],
      fileDiffs: [toFileDiff("src/staged.ts")],
    });
    const input = () => screen.getByTestId("agent-studio-git-commit-message-input");
    const type = async (value: string) => {
      await act(async () => {
        fireEvent.change(input(), { target: { value } });
        await flush();
      });
    };

    await type("fix: first");
    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-commit-submit-button"));
      await flush();
    });
    await type("fix: typed while the commit ran");
    await act(async () => {
      results[0]?.(true);
      await flush();
    });
    expect(input()).toHaveProperty("value", "fix: typed while the commit ran");

    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-studio-git-commit-submit-button"));
      await flush();
    });
    await act(async () => {
      results[1]?.(false);
      await flush();
    });
    expect(commit).toHaveBeenCalledTimes(2);
    expect(input()).toHaveProperty("value", "fix: typed while the commit ran");
  });

  test("describes the deletion of an untracked file in the discard dialog", async () => {
    const confirmDiscard = mock(async () => {});
    const cancelDiscard = mock(() => {});
    await renderPanel({
      pendingDiscard: {
        group: "unstaged",
        selection: { kind: "file", filePath: "notes/todo.txt" },
        isUntrackedFile: true,
      },
      confirmDiscard,
      cancelDiscard,
    });

    const dialog = screen.getByTestId("agent-studio-git-discard-modal");
    expect(screen.getByRole("heading", { name: "Delete untracked file?" })).toBeDefined();
    expect(dialog.textContent).toContain(
      "This deletes the untracked file notes/todo.txt. You cannot undo this.",
    );
    const summary = screen.getByTestId("agent-studio-git-discard-summary");
    expect(Array.from(summary.querySelectorAll("dd"), (node) => node.textContent)).toEqual([
      "notes/todo.txt",
      "Unstaged",
      "Whole file",
    ]);
    const confirm = screen.getByTestId("agent-studio-git-confirm-discard-button");
    expect(confirm.textContent).toBe("Delete file");

    await act(async () => {
      fireEvent.click(confirm);
      fireEvent.click(screen.getByTestId("agent-studio-git-cancel-discard-button"));
      await flush();
    });
    expect(confirmDiscard).toHaveBeenCalledTimes(1);
    expect(cancelDiscard).toHaveBeenCalled();
  });

  test("describes a staged chunk discard in the discard dialog", async () => {
    await renderPanel({
      pendingDiscard: {
        group: "staged",
        selection: { kind: "hunk", filePath: "src/a.ts", hunkIndex: 1 },
        isUntrackedFile: false,
      },
      confirmDiscard: async () => {},
      cancelDiscard: () => {},
    });

    const dialog = screen.getByTestId("agent-studio-git-discard-modal");
    expect(screen.getByRole("heading", { name: "Discard staged changes?" })).toBeDefined();
    expect(dialog.textContent).toContain(
      "This removes the selected staged chunk of src/a.ts from the next commit and from the working file. Unrelated unstaged edits stay.",
    );
    const summary = screen.getByTestId("agent-studio-git-discard-summary");
    expect(Array.from(summary.querySelectorAll("dd"), (node) => node.textContent)).toEqual([
      "src/a.ts",
      "Staged",
      "Chunk 2",
    ]);
    expect(screen.getByTestId("agent-studio-git-confirm-discard-button").textContent).toBe(
      "Discard chunk",
    );
  });

  test("shows a refresh failure notice and spins refresh while a refresh runs", async () => {
    const model = baseModel({ refreshError: "git fetch failed.", isRefreshing: true });
    const view = await renderPanelModel(model);

    expect(screen.getByTestId("agent-studio-git-refresh-error").textContent).toBe(
      "Refresh failed: git fetch failed.",
    );
    const refreshButton = screen.getByTestId("agent-studio-git-refresh-button");
    expect(refreshButton.innerHTML).toContain("animate-spin");
    expect(refreshButton.hasAttribute("disabled")).toBe(true);

    await rerenderPanel(view, { ...model, refreshError: null, isRefreshing: false });
    expect(screen.queryByTestId("agent-studio-git-refresh-error")).toBeNull();
    expect(screen.getByTestId("agent-studio-git-refresh-button").innerHTML).not.toContain(
      "animate-spin",
    );
    expect(screen.getByTestId("agent-studio-git-refresh-button").hasAttribute("disabled")).toBe(
      false,
    );
  });

  test("shows a failed Git change above the lists", async () => {
    await renderPanel({
      diffScope: "uncommitted",
      changeError: "Stage failed: the index is locked.",
    });

    const notice = screen.getByTestId("agent-studio-git-change-error");
    expect(notice.getAttribute("role")).toBe("alert");
    expect(notice.textContent).toBe("Stage failed: the index is locked.");
  });

  test("shows a failed Branch changes read once and hides it on every tab after a dismissal", async () => {
    const error = "fatal: bad object refs/remotes/origin/main";
    const model = baseModel({
      diffScope: "target",
      comparisonReadError: error,
      comparisonUnavailableReason: error,
    });
    await renderPanelModel(model);

    expect(screen.getByTestId("agent-studio-git-read-error").textContent).toBe(error);
    expect(screen.getAllByText(error)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(error)).toBeNull();

    // The other tabs show the same failure, so one dismissal hides it on all of them.
    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId("agent-studio-git-diff-scope-uncommitted"), {
        button: 0,
      });
      await flush();
    });
    expect(screen.queryByText(error)).toBeNull();
  });

  test("shows a new read failure after the user closed an equal Refresh failure", async () => {
    const error = "fatal: index.lock exists";
    const withError = (text: string | null) => ({
      ...baseModel({ subjectKey: "closed-refresh", diffScope: "target", refreshError: error }),
      comparisonReadError: text,
    });
    const view = await renderPanelModel(withError(error));
    // The header shows the failure of the Refresh, so the list does not repeat it.
    expect(screen.queryByTestId("agent-studio-git-read-error")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    for (const text of [null, error]) await rerenderPanel(view, withError(text));
    expect(screen.getByTestId("agent-studio-git-read-error").textContent).toBe(error);
  });

  test("shows a Branch changes failure again when the read recovered behind another tab", async () => {
    const error = "fatal: bad object refs/remotes/origin/main";
    const withError = (text: string | null) =>
      baseModel({
        subjectKey: "hidden-tab-recovery",
        diffScope: "target",
        comparisonReadError: text,
        comparisonUnavailableReason: text,
      });
    const view = await renderPanelModel(withError(error));
    const show = (text: string | null) => rerenderPanel(view, withError(text));
    const openTab = (scope: "uncommitted" | "target") =>
      act(async () => {
        fireEvent.mouseDown(screen.getByTestId(`agent-studio-git-diff-scope-${scope}`), {
          button: 0,
        });
        await flush();
      });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await openTab("uncommitted");
    await show(null);
    await show(error);
    await openTab("target");

    expect(screen.getByTestId("agent-studio-git-read-error").textContent).toBe(error);
  });
});

test("disables a discard confirmation until a pending push completes", async () => {
  const confirm = mock(async () => {});
  const model = baseModel({
    pendingDiscard: {
      group: "unstaged",
      selection: { kind: "file", filePath: "src/main.ts" },
      isUntrackedFile: false,
    },
    isPushing: true,
    confirmDiscard: confirm,
    cancelDiscard: () => {},
  });
  const view = render(renderAgentStudioGitPanelElement(model));
  const button = screen.getByTestId("agent-studio-git-confirm-discard-button");
  expect(button.hasAttribute("disabled")).toBe(true);
  fireEvent.click(button);
  expect(confirm).not.toHaveBeenCalled();
  await act(async () => {
    view.rerender(renderAgentStudioGitPanelElement({ ...model, isPushing: false }));
  });
  const ready = screen.getByTestId("agent-studio-git-confirm-discard-button");
  expect(ready.hasAttribute("disabled")).toBe(false);
  await act(async () => {
    fireEvent.click(ready);
  });
  expect(confirm).toHaveBeenCalledTimes(1);
});
