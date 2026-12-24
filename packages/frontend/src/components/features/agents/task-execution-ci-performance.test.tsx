import { describe, expect, test } from "bun:test";
import type { PullRequestReviewActivity, PullRequestReviewContext } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { type PropsWithChildren, type ReactElement, useState } from "react";
import { ThemeProvider } from "@/components/layout/theme-provider";
import { QueryProvider } from "@/test-utils/query-provider";
import { pullRequestReviewQueryKeys } from "@openducktor/frontend-core/queries/pull-request-review";
import { withAnimationFrameTestDriver } from "@openducktor/frontend-core/test-support/animation-frame-test-driver";
import { CommandPaletteTestContext } from "@/test-utils/command-palette-test-context";
import type { AgentStudioGitPanelModel } from "./agent-studio-git-panel";
import { SessionPanel, type ToolTabKind } from "@/features/session-panels";
import { createSessionPanelFixture } from "@/test-utils/session-panel-fixtures";
import { SessionViewControls } from "./session-view-controls";
import {
  type TaskExecutionToolsModel,
  useTaskExecutionToolTabs,
} from "./use-task-execution-tool-tabs";

type TaskExecutionPanelModel = TaskExecutionToolsModel & {
  tabs: ToolTabKind[];
  activeTabId: ToolTabKind;
};

function TaskExecutionPanel({
  model,
  onSelect,
}: {
  model: TaskExecutionPanelModel;
  onSelect: (kind: ToolTabKind) => void;
}): ReactElement {
  const toolTabs = useTaskExecutionToolTabs(model);
  return (
    <SessionPanel
      model={createSessionPanelFixture({
        tabs: model.tabs.map((kind) => ({ id: kind, kind })),
        selectedTabId: model.activeTabId,
        onSelect: (entryId) => onSelect(entryId === "ci_checks" ? "ci_checks" : "diffs"),
      })}
      toolTabs={toolTabs}
    />
  );
}

const ciQueryInput = {
  workspaceId: "workspace-1",
  taskId: "task-12",
};

const createPerformanceComment = (index: number): PullRequestReviewActivity => ({
  id: `performance-comment-${index}`,
  author: index % 2 === 0 ? "reviewer" : "review-bot[bot]",
  authorAvatarUrl: null,
  body: [
    `## Review comment ${index}`,
    `Performance marker ${index}`,
    ...Array.from(
      { length: 20 },
      (_, paragraphIndex) =>
        `- Check item ${paragraphIndex}: keep the CI panel responsive while review details render.`,
    ),
  ].join("\n\n"),
  patch: `@@ -1,2 +1,2 @@\n-const previous${index} = false;\n+const next${index} = true;`,
  suggestionPatches: [
    `@@ -8,1 +8,1 @@\n-disabled={isCheckLoading${index}}\n+disabled={isAnyCheckLoading${index}}`,
  ],
  suggestionWarning: null,
  url: `https://github.com/openai/openducktor/pull/110#discussion_r${index}`,
  createdAt: "2026-07-10T10:00:00Z",
  updatedAt: null,
  path: `src/check-${index}.ts`,
  line: index + 1,
  threadId: `performance-thread-${index}`,
  isResolved: false,
  source: "review_thread",
});

const createLoadedCiContext = (
  comments: PullRequestReviewActivity[],
): PullRequestReviewContext => ({
  status: "loaded",
  providerId: "github",
  pullRequest: {
    providerId: "github",
    number: 110,
    title: "Panel polish",
    url: "https://github.com/openai/openducktor/pull/110",
    state: "open",
  },
  aggregateStatus: "unknown",
  checks: [],
  comments,
  reviewThreads: {
    openCount: comments.length,
  },
  refreshedAt: "2026-07-08T10:08:00Z",
});

const gitModel: AgentStudioGitPanelModel = {
  dismissActionError: () => {},
  subjectKey: "task-12",
  contextMode: "worktree",
  branch: "feature/task-12",
  worktreePath: "/tmp/worktree/task-12",
  targetBranch: "origin/main",
  scopeStatesByScope: {
    target: {
      branch: "feature/task-12",
      localChanges: null,
      fileDiffs: [],
      fileStatuses: [],
      uncommittedFileCount: 0,
      commitsAheadBehind: null,
      upstreamAheadBehind: null,
      upstreamStatus: "tracking",
      error: null,
      hashVersion: 1,
      statusHash: "0123456789abcdef",
      diffHash: "fedcba9876543210",
    },
    uncommitted: {
      branch: "feature/task-12",
      localChanges: null,
      fileDiffs: [],
      fileStatuses: [],
      uncommittedFileCount: 0,
      commitsAheadBehind: null,
      upstreamAheadBehind: null,
      upstreamStatus: "tracking",
      error: null,
      hashVersion: 1,
      statusHash: "0123456789abcdef",
      diffHash: "fedcba9876543210",
    },
  },
  loadedScopesByScope: { target: true, uncommitted: true },
  commitsAheadBehind: null,
  upstreamAheadBehind: null,
  upstreamStatus: "tracking",
  fileStatuses: [],
  hashVersion: 1,
  statusHash: "0123456789abcdef",
  diffHash: "fedcba9876543210",
  uncommittedFileCount: 0,
  isLoading: false,
  refresh: async () => {},
  isCommitting: false,
  isPushing: false,
  isRebasing: false,
  commitError: null,
  pushError: null,
  rebaseError: null,
  commit: async () => true,
  pushBranch: async () => {},
  rebaseOntoTarget: async () => {},
};

const basePanelModel = {
  tabs: ["diffs", "ci_checks"],
  activeTabId: "diffs",
  documentModel: null,
  gitModel,
  fileExplorerModel: {
    runnerId: null,
    rootPath: null,
    targetBranch: null,
    unavailableReason: "No repository is selected.",
    isActive: false,
    onOpenFile: () => {},
  },
  ciChecksModel: {
    isActive: false,
    queryInput: ciQueryInput,
  },
} satisfies TaskExecutionPanelModel;

function CiPerformanceHarness({
  initiallyOpen,
  initialTabId,
}: {
  initiallyOpen: boolean;
  initialTabId: TaskExecutionPanelModel["activeTabId"];
}): ReactElement {
  const [isOpen, setIsOpen] = useState(initiallyOpen);
  const [activeTabId, setActiveTabId] = useState(initialTabId);

  return (
    <>
      <SessionViewControls
        bottom={{ isAvailable: false, isOpen: false, onToggle: () => {} }}
        right={{ isOpen, onToggle: () => setIsOpen((current) => !current) }}
      />
      {isOpen ? (
        <TaskExecutionPanel
          onSelect={setActiveTabId}
          model={{
            ...basePanelModel,
            activeTabId,
            ciChecksModel: {
              isActive: activeTabId === "ci_checks",
              queryInput: ciQueryInput,
            },
          }}
        />
      ) : null}
    </>
  );
}

function SeedCiPerformanceContext({
  children,
  context,
}: PropsWithChildren<{ context: PullRequestReviewContext }>): ReactElement {
  const queryClient = useQueryClient();
  useState(() => {
    queryClient.setQueryData(pullRequestReviewQueryKeys.context(ciQueryInput), context);
    return context;
  });
  return <>{children}</>;
}

const renderCiPerformanceHarness = ({
  comments,
  initiallyOpen,
  initialTabId,
}: {
  comments: PullRequestReviewActivity[];
  initiallyOpen: boolean;
  initialTabId: TaskExecutionPanelModel["activeTabId"];
}) =>
  render(
    <QueryProvider>
      <ThemeProvider defaultTheme="light">
        <SeedCiPerformanceContext context={createLoadedCiContext(comments)}>
          <CommandPaletteTestContext>
            <CiPerformanceHarness initiallyOpen={initiallyOpen} initialTabId={initialTabId} />
          </CommandPaletteTestContext>
        </SeedCiPerformanceContext>
      </ThemeProvider>
    </QueryProvider>,
  );

describe("TaskExecutionPanel CI performance", () => {
  // Rendering 100 long review comments can exceed the default limit under CI load.
  test("activates cached CI content before queued comment body work", async () => {
    await withAnimationFrameTestDriver(async (frameDriver) => {
      const comments = Array.from({ length: 100 }, (_, index) => createPerformanceComment(index));
      const view = renderCiPerformanceHarness({
        comments,
        initiallyOpen: true,
        initialTabId: "diffs",
      });
      const scoped = within(view.container);
      const ciTab = scoped.getByRole("tab", { name: /CI Checks/ });

      expect(scoped.queryByText("Performance marker 0")).toBeNull();
      fireEvent.mouseDown(ciTab, { button: 0, ctrlKey: false });

      expect(ciTab.getAttribute("aria-selected")).toBe("true");
      expect(scoped.getAllByRole("article")).toHaveLength(100);
      expect(scoped.queryByText("Performance marker 0")).toBeNull();
      expect(frameDriver.pendingFrameCount()).toBeGreaterThan(0);

      view.unmount();
      await frameDriver.flushMicrotasks();
    });
  }, 5000);

  // Switching a panel with 100 long review comments can exceed the default limit under CI load.
  test("cancels hidden CI work and schedules it again when reopened", async () => {
    await withAnimationFrameTestDriver(async (frameDriver) => {
      const comments = Array.from({ length: 100 }, (_, index) => createPerformanceComment(index));
      const view = renderCiPerformanceHarness({
        comments,
        initiallyOpen: true,
        initialTabId: "ci_checks",
      });
      const diffsTab = screen.getByRole("tab", { name: "Diffs" });

      expect(screen.getByText("Comments")).toBeTruthy();
      expect(screen.queryByText("Performance marker 0")).toBeNull();
      expect(frameDriver.pendingFrameCount()).toBeGreaterThan(0);

      fireEvent.mouseDown(diffsTab, { button: 0, ctrlKey: false });

      expect(diffsTab.getAttribute("aria-selected")).toBe("true");
      expect(screen.queryByText("Comments")).toBeNull();

      const reopenedCiTab = screen.getByRole("tab", { name: /CI Checks/ });
      fireEvent.mouseDown(reopenedCiTab, { button: 0, ctrlKey: false });

      expect(reopenedCiTab.getAttribute("aria-selected")).toBe("true");
      expect(screen.getByText("Comments")).toBeTruthy();
      expect(screen.queryByText("Performance marker 0")).toBeNull();
      expect(frameDriver.pendingFrameCount()).toBeGreaterThan(0);

      view.unmount();
      await frameDriver.flushMicrotasks();
    });
  }, 5000);

  test("reopens a selected CI panel before queued comment body work", async () => {
    await withAnimationFrameTestDriver(async (frameDriver) => {
      const comments = Array.from({ length: 40 }, (_, index) => createPerformanceComment(index));
      const view = renderCiPerformanceHarness({
        comments,
        initiallyOpen: false,
        initialTabId: "ci_checks",
      });
      const scoped = within(view.container);

      fireEvent.click(scoped.getByRole("button", { name: "Show right panel" }));

      expect(scoped.getByRole("tab", { name: /CI Checks/ }).getAttribute("aria-selected")).toBe(
        "true",
      );
      expect(scoped.getAllByRole("article")).toHaveLength(40);
      expect(scoped.queryByText("Performance marker 0")).toBeNull();
      expect(frameDriver.pendingFrameCount()).toBeGreaterThan(0);

      view.unmount();
      await frameDriver.flushMicrotasks();
    });
  });
});
