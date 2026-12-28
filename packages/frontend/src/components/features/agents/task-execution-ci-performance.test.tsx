import { describe, expect, test } from "bun:test";
import type { PullRequestReviewActivity, PullRequestReviewContext } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { type PropsWithChildren, type ReactElement, useState } from "react";
import { ThemeProvider } from "@/components/layout/theme-provider";
import { QueryProvider } from "@/test-utils/query-provider";
import { pullRequestReviewQueryKeys } from "@openducktor/frontend-core/queries/pull-request-review";
import { withAnimationFrameTestDriver } from "@openducktor/frontend-core/test-support/animation-frame-test-driver";
import { CommandPaletteTestContext } from "@/test-utils/command-palette-test-context";
import { cleanGitPanelModel } from "./agent-studio-git-panel.test-support";
import { SessionPanel, type ToolTabKind } from "@/features/session-panels";
import { createSessionPanelFixture } from "@/test-utils/session-panel-fixtures";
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

const basePanelModel = {
  tabs: ["diffs", "ci_checks"],
  activeTabId: "diffs",
  documentModel: null,
  gitModel: cleanGitPanelModel,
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

function CiPerformanceHarness(): ReactElement {
  const [activeTabId, setActiveTabId] =
    useState<TaskExecutionPanelModel["activeTabId"]>("ci_checks");

  return (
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

const renderCiPerformanceHarness = (comments: PullRequestReviewActivity[]) =>
  render(
    <QueryProvider>
      <ThemeProvider defaultTheme="light">
        <SeedCiPerformanceContext context={createLoadedCiContext(comments)}>
          <CommandPaletteTestContext>
            <CiPerformanceHarness />
          </CommandPaletteTestContext>
        </SeedCiPerformanceContext>
      </ThemeProvider>
    </QueryProvider>,
  );

describe("TaskExecutionPanel CI performance", () => {
  test("cancels hidden CI work and schedules it again when reopened", async () => {
    await withAnimationFrameTestDriver(async (frameDriver) => {
      const comments = Array.from({ length: 8 }, (_, index) => createPerformanceComment(index));
      const view = renderCiPerformanceHarness(comments);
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
  });
});
