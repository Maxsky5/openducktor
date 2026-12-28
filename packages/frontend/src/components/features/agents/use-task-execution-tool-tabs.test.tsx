import { WorkflowTestProvider } from "@/test-utils/workflow-provider";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { PullRequestReviewContext, WorkspaceFileTree } from "@openducktor/contracts";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/components/layout/theme-provider";
import type { TaskArtifactsViewProps } from "@/components/features/task-artifacts/task-artifacts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { filesystemQueryKeys } from "@openducktor/frontend-core/queries/filesystem";
import { pullRequestReviewQueryKeys } from "@openducktor/frontend-core/queries/pull-request-review";
import { cleanGitPanelModel } from "./agent-studio-git-panel.test-support";
import { SessionPanel, type ToolTabKind } from "@/features/session-panels";
import { createSessionPanelFixture } from "@/test-utils/session-panel-fixtures";
import {
  type TaskExecutionToolsModel,
  useTaskExecutionToolTabs,
} from "./use-task-execution-tool-tabs";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

type TaskRightPanelModel = TaskExecutionToolsModel & {
  tabs: ToolTabKind[];
  activeTabId: ToolTabKind;
};

/** The right panel as the task page renders it, with the task tool tabs. */
function TaskRightPanel({ model }: { model: TaskRightPanelModel }) {
  const toolTabs = useTaskExecutionToolTabs(model);
  return (
    <SessionPanel
      model={createSessionPanelFixture({
        tabs: model.tabs.map((kind) => ({ id: kind, kind })),
        selectedTabId: model.activeTabId,
      })}
      toolTabs={toolTabs}
    />
  );
}
let fileTreeSelectedPaths: string[] = [];
let fileTreeSubscriber: (() => void) | null = null;

const actualPierreTrees = await import("@pierre/trees");
const actualPierreTreesReact = await import("@pierre/trees/react");
let moduleSpies: Array<{ mockRestore: () => void }> = [];

beforeEach(() => {
  fileTreeSelectedPaths = [];
  fileTreeSubscriber = null;

  moduleSpies = [
    spyOn(actualPierreTrees, "themeToTreeStyles").mockImplementation(() => ({})),
    spyOn(actualPierreTreesReact, "FileTree").mockImplementation(() =>
      createElement("div", { "data-testid": "mock-pierre-file-tree" }),
    ),
    spyOn(actualPierreTreesReact, "useFileTree").mockImplementation((options) => {
      const [model] = useState(() => {
        const fileTree = new actualPierreTrees.FileTree(options);
        const originalGetItem = fileTree.getItem.bind(fileTree);
        fileTree.getSelectedPaths = () => fileTreeSelectedPaths;
        fileTree.subscribe = (subscriber) => {
          fileTreeSubscriber = subscriber;
          return () => {
            fileTreeSubscriber = null;
          };
        };
        fileTree.getItem = (path) => {
          const item = originalGetItem(path);
          if (!item) return null;
          item.deselect = () => {
            fileTreeSelectedPaths = fileTreeSelectedPaths.filter(
              (selectedPath) => selectedPath !== path,
            );
          };
          return item;
        };
        return fileTree;
      });
      return { model };
    }),
  ];
});

afterEach(() => {
  cleanup();
  for (const moduleSpy of moduleSpies) {
    moduleSpy.mockRestore();
  }
  moduleSpies = [];
});

const ciQueryInput = {
  workspaceId: "workspace-1",
  taskId: "task-12",
  workingDirectory: "/tmp/worktree/task-12",
};

type LoadedCiChecks = Extract<PullRequestReviewContext, { status: "loaded" }>["checks"];

const ciCheck = (
  name: string,
  status: LoadedCiChecks[number]["status"],
  conclusion: LoadedCiChecks[number]["conclusion"],
): LoadedCiChecks[number] => ({
  name,
  workflow: "CI",
  status,
  conclusion,
  url: null,
  details: null,
  startedAt: null,
  completedAt: null,
});

const createLoadedCiContext = ({
  checks,
  openThreadCount,
}: {
  checks: LoadedCiChecks;
  openThreadCount: number;
}): PullRequestReviewContext => ({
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
  checks,
  comments: [],
  reviewThreads: {
    openCount: openThreadCount,
  },
  refreshedAt: "2026-07-08T10:08:00Z",
});

const basePanelModel = {
  tabs: ["document", "diffs", "files", "ci_checks"],
  activeTabId: "document",
  documentModel: {
    workspaceId: "workspace-1",
    taskId: "task-1",
    selection: { kind: "collection" },
    onSelectionChange: () => {},
  } satisfies TaskArtifactsViewProps,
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
    queryInput: null,
  },
} satisfies TaskRightPanelModel;

const renderPanel = (model: TaskRightPanelModel): string =>
  renderToStaticMarkup(
    createElement(
      WorkflowTestProvider,
      null,
      createElement(ThemeProvider, null, createElement(TaskRightPanel, { model })),
    ),
  );

/** Opens the Files tab with a loaded tree of the requested folder. */
const renderFilesTab = async (
  requestedRoot: string,
  fileTree: WorkspaceFileTree,
  onOpenFile: TaskRightPanelModel["fileExplorerModel"]["onOpenFile"],
): Promise<void> => {
  const connection = createTestClientConnection();
  connection.queryClient.setQueryData(
    filesystemQueryKeys.tree(TEST_RUNNER_ID, requestedRoot, "origin/main"),
    fileTree,
  );
  const model: TaskRightPanelModel = {
    ...basePanelModel,
    tabs: ["diffs", "files"],
    activeTabId: "files",
    documentModel: null,
    fileExplorerModel: {
      runnerId: TEST_RUNNER_ID,
      rootPath: requestedRoot,
      targetBranch: "origin/main",
      unavailableReason: null,
      isActive: true,
      onOpenFile,
    },
    ciChecksModel: null,
  };
  await act(async () =>
    render(
      <ClientConnectionProvider connection={connection}>
        <ThemeProvider>
          <TaskRightPanel model={model} />
        </ThemeProvider>
      </ClientConnectionProvider>,
    ),
  );
  await waitFor(() => expect(fileTreeSubscriber).not.toBeNull());
};

const renderPanelWithCiData = (context: PullRequestReviewContext): string => {
  const connection = createTestClientConnection();
  const queryClient = connection.queryClient;
  queryClient.setQueryData(pullRequestReviewQueryKeys.context(ciQueryInput), context);
  return renderToStaticMarkup(
    createElement(
      ClientConnectionProvider,
      { connection },
      createElement(
        ThemeProvider,
        null,
        createElement(TaskRightPanel, {
          model: {
            ...basePanelModel,
            ciChecksModel: {
              isActive: false,
              queryInput: ciQueryInput,
            },
          },
        }),
      ),
    ),
  );
};

describe("useTaskExecutionToolTabs", () => {
  test("renders the task tool tabs and document content", () => {
    const html = renderPanel(basePanelModel);

    for (const label of ["Artifacts", "Diffs", "Files", "CI Checks"]) {
      expect(html).toContain(`aria-label="${label}"`);
    }
    expect(html.match(/data-selected="true"/g)?.length).toBe(1);
    expect(html).toContain("Task artifacts");
  });

  test("renders cached CI status dot colors in the tab header", () => {
    const cases = [
      {
        expectedClassName: "bg-green-500",
        context: createLoadedCiContext({
          checks: [ciCheck("build", "completed", "success")],
          openThreadCount: 0,
        }),
      },
      {
        expectedClassName: "bg-sky-500",
        context: createLoadedCiContext({
          checks: [ciCheck("test", "in_progress", null)],
          openThreadCount: 0,
        }),
      },
      {
        expectedClassName: "bg-rose-500",
        context: createLoadedCiContext({
          checks: [ciCheck("lint", "completed", "failure")],
          openThreadCount: 0,
        }),
      },
    ];

    for (const testCase of cases) {
      const html = renderPanelWithCiData(testCase.context);

      expect(html).toContain("task-execution-tab-ci-check-status");
      expect(html).toContain(testCase.expectedClassName);
    }
  });

  test("renders the open review-thread counter only when threads are open", () => {
    const htmlWithOpenThreads = renderPanelWithCiData(
      createLoadedCiContext({
        checks: [ciCheck("lint", "completed", "failure")],
        openThreadCount: 2,
      }),
    );

    expect(htmlWithOpenThreads).toContain("task-execution-tab-ci-open-threads");
    expect(htmlWithOpenThreads).toContain("bg-warning-surface");
    expect(htmlWithOpenThreads).toContain("text-warning-surface-foreground");
    expect(htmlWithOpenThreads).toContain(">2</span>");
    expect(htmlWithOpenThreads).toContain(
      'aria-label="CI Checks, failing checks, 2 open review threads"',
    );

    const htmlWithoutOpenThreads = renderPanelWithCiData(
      createLoadedCiContext({
        checks: [ciCheck("build", "completed", "success")],
        openThreadCount: 0,
      }),
    );

    expect(htmlWithoutOpenThreads).not.toContain("task-execution-tab-ci-open-threads");
    expect(htmlWithoutOpenThreads).toContain('aria-label="CI Checks, passing checks"');
  });

  test("renders Git content in the Diffs tab", () => {
    const html = renderPanel({
      ...basePanelModel,
      tabs: ["diffs", "files"],
      activeTabId: "diffs",
      documentModel: null,
      ciChecksModel: null,
    });

    expect(html).toContain("Current branch");
    expect(html).toContain("Compare with");
    expect(html).toContain("origin/main");
  });

  test("renders a copyable file explorer working directory without a duplicate search input", () => {
    const html = renderPanel({
      ...basePanelModel,
      tabs: ["diffs", "files"],
      activeTabId: "files",
      documentModel: null,
      fileExplorerModel: {
        runnerId: TEST_RUNNER_ID,
        rootPath: "/repo/.worktrees/task-12",
        targetBranch: "origin/main",
        unavailableReason: null,
        isActive: true,
        onOpenFile: () => {},
      },
      ciChecksModel: null,
    });

    expect(html).toContain("task-execution-file-explorer-root-path");
    expect(html).toContain("/repo/.worktrees/task-12");
    expect(html).toContain("task-execution-file-explorer-copy-root-path");
    expect(html).toContain("Copy working directory");
    expect(html).not.toContain("Search files");
  });

  test("selects files with the canonical root returned by the host", async () => {
    const onOpenFile = mock(() => {});
    const requestedRoot = "/repo/symlinked-worktree";
    const fileTree: WorkspaceFileTree = {
      rootPath: "/private/repo/worktree",
      entries: [
        {
          kind: "file",
          path: "src/index.ts",
          size: 24,
          mtimeMs: 1_760_000_000_000,
          gitStatus: null,
        },
      ],
    };
    await renderFilesTab(requestedRoot, fileTree, onOpenFile);
    fileTreeSelectedPaths = ["src/index.ts"];
    act(() => fileTreeSubscriber?.());

    expect(onOpenFile).toHaveBeenCalledWith({
      rootPath: fileTree.rootPath,
      relativePath: "src/index.ts",
    });
  });

  test("opens each picked file and clears the tree selection, so a second click opens it again", async () => {
    const onOpenFile = mock((_file: { rootPath: string; relativePath: string }) => {});
    const rootPath = "/repo/.worktrees/task-12";
    const fileTree: WorkspaceFileTree = {
      rootPath,
      entries: [{ kind: "file", path: "src/first.ts", size: 24, mtimeMs: 1, gitStatus: null }],
    };
    await renderFilesTab(rootPath, fileTree, onOpenFile);
    for (let click = 0; click < 2; click += 1) {
      fileTreeSelectedPaths = ["src/first.ts"];
      act(() => fileTreeSubscriber?.());
      expect(fileTreeSelectedPaths).toEqual([]);
    }

    expect(onOpenFile.mock.calls).toEqual([
      [{ rootPath, relativePath: "src/first.ts" }],
      [{ rootPath, relativePath: "src/first.ts" }],
    ]);
  });
});
