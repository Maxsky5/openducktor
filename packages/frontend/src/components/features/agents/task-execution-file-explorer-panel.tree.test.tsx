import { describe, expect, spyOn, test } from "bun:test";
import type { WorkspaceFileTree, WorkspaceFileTreeEntry } from "@openducktor/contracts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { SessionViewShownContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { workspaceFileTreeQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import { TaskExecutionFileExplorerPanel } from "./task-execution-file-explorer-panel";
import { SessionPanel } from "@/features/session-panels";
import { restoreAfterTestBody } from "@/test-utils/restore-after-test-body";
import { createSessionPanelFixture } from "@/test-utils/session-panel-fixtures";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { SystemOpenFileRequest } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import {
  platformQueryOptions,
  openInToolsQueryOptions,
} from "@openducktor/frontend-core/queries/system";
import { workspaceQueryKeys } from "@openducktor/frontend-core/queries/workspace";
import { createSettingsSnapshotFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";

const actualThemeProvider = await import("@/components/layout/theme-provider");

const ROOT_PATH = "/repo";

const entry = (kind: WorkspaceFileTreeEntry["kind"], path: string): WorkspaceFileTreeEntry => ({
  kind,
  path,
  size: kind === "file" ? 24 : null,
  mtimeMs: null,
  gitStatus: null,
});

const TREE: WorkspaceFileTree = {
  rootPath: ROOT_PATH,
  entries: [
    entry("file", "README.md"),
    entry("directory", "src"),
    entry("file", "src/app.ts"),
    entry("directory", "src/lib"),
    entry("file", "src/lib/util.ts"),
  ],
};

/** Runs a test body with the light theme. The next test starts after this body ends. */
const panelTest = (name: string, body: () => Promise<void>): void => {
  test(name, async () => {
    const themeSpy = spyOn(actualThemeProvider, "useTheme").mockImplementation(() => ({
      theme: "light",
      appearance: "light",
      themePreference: "light",
      setThemePreference: () => {},
    }));
    const endBody = restoreAfterTestBody(() => {
      cleanup();
      themeSpy.mockRestore();
    });
    try {
      await body();
    } finally {
      endBody();
    }
  });
};

const renderPanel = (
  onOpenFile: (file: { relativePath: string }) => void = () => {},
  host: Partial<HostClient> = {},
) => {
  const connection = createTestClientConnection({ client: host });
  const client = connection.queryClient;
  client.setQueryData(
    workspaceFileTreeQueryOptions(TEST_RUNNER_ID, ROOT_PATH, null).queryKey,
    TREE,
  );
  function Tools({ rootPath }: { rootPath: string }) {
    const [activeTabId, setActiveTabId] = useState("files");
    const explorer = (
      <TaskExecutionFileExplorerPanel
        model={{
          runnerId: TEST_RUNNER_ID,
          rootPath,
          targetBranch: null,
          unavailableReason: null,
          isActive: false,
          onOpenFile,
        }}
      />
    );
    return (
      <SessionPanel
        model={createSessionPanelFixture({
          selectedTabId: activeTabId,
          onSelect: setActiveTabId,
        })}
        toolTabs={{ diffs: { content: <div>Git changes</div> }, files: { content: explorer } }}
      />
    );
  }
  const panel = (rootPath: string) => (
    <ClientConnectionProvider connection={connection}>
      <Tools rootPath={rootPath} />
    </ClientConnectionProvider>
  );
  const view = render(panel(ROOT_PATH));
  return { client, setRootPath: (rootPath: string) => view.rerender(panel(rootPath)) };
};

// Pierre Trees renders the tree in a shadow root and updates it after a task.
const flushTree = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const treeRowPaths = (): string[] =>
  Array.from(
    screen
      .getByLabelText("Workspace file explorer")
      .shadowRoot?.querySelectorAll('[role="treeitem"]') ?? [],
    (row) => row.getAttribute("data-item-path") ?? "",
  );

const searchField = (): HTMLElement => screen.getByRole("textbox", { name: "Search files" });

const treeRow = (path: string): Element => {
  const row = screen
    .getByLabelText("Workspace file explorer")
    .shadowRoot?.querySelector(`[role="treeitem"][data-item-path="${path}"]`);
  if (!row) throw new Error(`Tree row not found: ${path}`);
  return row;
};

const clickRow = async (path: string): Promise<void> => {
  const row = screen
    .getByLabelText("Workspace file explorer")
    .shadowRoot?.querySelector(`[role="treeitem"][data-item-path="${path}"]`);
  if (!row) throw new Error(`Tree row not found: ${path}`);
  fireEvent.click(row);
  await flushTree();
};

describe("TaskExecutionFileExplorerPanel", () => {
  panelTest(
    "opens the file menu of a file row, runs an Open with app, and has no folder menu",
    async () => {
      const opened: string[] = [];
      const launched: SystemOpenFileRequest[] = [];
      const { client } = renderPanel((file) => opened.push(file.relativePath), {
        systemOpenFile: async (request) => void launched.push(request),
      });
      client.setQueryData(openInToolsQueryOptions(TEST_RUNNER_ID).queryKey, [
        { toolId: "zed", iconDataUrl: null },
        { toolId: "vscode", iconDataUrl: null },
      ]);
      client.setQueryData(workspaceQueryKeys.settingsSnapshot(), createSettingsSnapshotFixture());
      client.setQueryData(platformQueryOptions(TEST_RUNNER_ID).queryKey, "darwin");
      await flushTree();

      fireEvent.contextMenu(treeRow("src/"));
      await flushTree();
      expect(screen.queryByRole("menu")).toBeNull();

      fireEvent.contextMenu(treeRow("README.md"));
      await flushTree();
      expect(screen.getByRole("menu")).toBeDefined();
      fireEvent.keyDown(screen.getByRole("menuitem", { name: "Open with" }), { key: "ArrowRight" });
      await flushTree();
      // The tree closes its menu on a mouse press outside its menu roots, also in a submenu.
      const app = await screen.findByRole("menuitem", { name: "VS Code" });
      fireEvent.mouseDown(app);
      await flushTree();
      await act(async () => fireEvent.click(app));

      expect(launched).toEqual([
        {
          runnerId: TEST_RUNNER_ID,
          filePath: "/repo/README.md",
          target: { kind: "tool", toolId: "vscode" },
        },
      ]);
      // The right-click opened no file.
      expect(opened).toEqual([]);
    },
  );

  panelTest("keeps open folders when switching to Git and back", async () => {
    renderPanel();
    await flushTree();
    expect(treeRowPaths()).toEqual(["src/", "README.md"]);
    await clickRow("src/");
    await clickRow("src/lib/");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Diffs" }), { button: 0 });
    await flushTree();
    expect(screen.queryByRole("textbox", { name: "Search files" })).toBeNull();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Files" }), { button: 0 });
    await flushTree();
    expect(treeRowPaths()).toContain("src/lib/util.ts");
  });

  panelTest("opens one file when the user selects all rows", async () => {
    const opened: string[] = [];
    renderPanel((file) => opened.push(file.relativePath));
    await flushTree();
    await clickRow("src/");
    const row = screen
      .getByLabelText("Workspace file explorer")
      .shadowRoot?.querySelector('[role="treeitem"][data-item-path="README.md"]');
    if (!row) throw new Error("Tree row not found: README.md");

    fireEvent.keyDown(row, { key: "a", ctrlKey: true });
    await flushTree();

    expect(opened).toHaveLength(1);
  });

  panelTest("keeps open folders while a full refresh replaces the cached tree", async () => {
    const { client } = renderPanel();
    await flushTree();
    await clickRow("src/");
    await clickRow("src/lib/");
    await act(async () => {
      await client.resetQueries({
        queryKey: workspaceFileTreeQueryOptions(TEST_RUNNER_ID, ROOT_PATH, null).queryKey,
      });
    });
    await flushTree();
    await act(async () => {
      client.setQueryData(
        workspaceFileTreeQueryOptions(TEST_RUNNER_ID, ROOT_PATH, null).queryKey,
        TREE,
      );
    });
    await flushTree();
    expect(treeRowPaths()).toContain("src/lib/util.ts");
  });

  panelTest("keeps open folders open through file additions, renames, and removals", async () => {
    const { client } = renderPanel();
    await flushTree();
    await clickRow("src/");
    await clickRow("src/lib/");
    expect(treeRowPaths()).toContain("src/lib/util.ts");

    await act(async () => {
      client.setQueryData(workspaceFileTreeQueryOptions(TEST_RUNNER_ID, ROOT_PATH, null).queryKey, {
        ...TREE,
        entries: [
          ...TREE.entries,
          entry("file", "src/lib/added.ts"),
          entry("directory", "src/added"),
          entry("file", "src/added/hidden.ts"),
        ],
      });
    });
    await flushTree();

    expect(treeRowPaths()).toContain("src/lib/util.ts");
    expect(treeRowPaths()).toContain("src/lib/added.ts");
    expect(treeRowPaths()).toContain("src/added/");
    expect(treeRowPaths()).not.toContain("src/added/hidden.ts");

    await act(async () => {
      client.setQueryData(workspaceFileTreeQueryOptions(TEST_RUNNER_ID, ROOT_PATH, null).queryKey, {
        ...TREE,
        entries: [
          ...TREE.entries.filter((item) => item.path !== "src/lib/util.ts"),
          entry("file", "src/lib/renamed.ts"),
        ],
      });
    });
    await flushTree();
    expect(treeRowPaths()).toContain("src/lib/renamed.ts");
    expect(treeRowPaths()).not.toContain("src/lib/added.ts");
    expect(treeRowPaths()).not.toContain("src/lib/util.ts");

    await act(async () => {
      client.setQueryData(workspaceFileTreeQueryOptions(TEST_RUNNER_ID, ROOT_PATH, null).queryKey, {
        ...TREE,
        entries: TREE.entries.filter((item) => !item.path.startsWith("src/lib")),
      });
    });
    await flushTree();
    expect(treeRowPaths()).toEqual(["src/", "src/app.ts", "README.md"]);
  });

  panelTest("keeps a closed parent closed and remembers its open child", async () => {
    const { client } = renderPanel();
    await flushTree();
    await clickRow("src/");
    await clickRow("src/lib/");
    await clickRow("src/");
    expect(treeRowPaths()).toEqual(["src/", "README.md"]);

    await act(async () => {
      client.setQueryData(workspaceFileTreeQueryOptions(TEST_RUNNER_ID, ROOT_PATH, null).queryKey, {
        ...TREE,
        entries: [...TREE.entries, entry("file", "src/lib/added.ts")],
      });
    });
    await flushTree();
    expect(treeRowPaths()).toEqual(["src/", "README.md"]);
    await clickRow("src/");
    expect(treeRowPaths()).toContain("src/lib/util.ts");
    expect(treeRowPaths()).toContain("src/lib/added.ts");
  });

  panelTest("restores the user's open folders after paths change during a search", async () => {
    const { client } = renderPanel();
    await flushTree();
    await clickRow("src/");
    await clickRow("src/lib/");
    fireEvent.change(searchField(), { target: { value: "README" } });
    await flushTree();
    expect(treeRowPaths()).toEqual(["README.md"]);

    await act(async () => {
      client.setQueryData(workspaceFileTreeQueryOptions(TEST_RUNNER_ID, ROOT_PATH, null).queryKey, {
        ...TREE,
        entries: [...TREE.entries, entry("file", "src/lib/added.ts")],
      });
    });
    await flushTree();
    expect(treeRowPaths()).toEqual(["README.md"]);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await flushTree();
    expect(treeRowPaths()).toContain("src/lib/util.ts");
    expect(treeRowPaths()).toContain("src/lib/added.ts");
  });

  panelTest("starts closed with no search when switching to another workspace", async () => {
    const { client, setRootPath } = renderPanel();
    await flushTree();
    await clickRow("src/");
    await clickRow("src/lib/");
    fireEvent.change(searchField(), { target: { value: "util" } });
    await flushTree();

    await act(async () => {
      client.setQueryData(
        workspaceFileTreeQueryOptions(TEST_RUNNER_ID, "/other-repo", null).queryKey,
        {
          ...TREE,
          rootPath: "/other-repo",
        },
      );
      setRootPath("/other-repo");
    });
    await flushTree();
    expect(searchField()).toHaveProperty("value", "");
    expect(treeRowPaths()).toEqual(["src/", "README.md"]);
  });

  for (const query of ["util", "added"]) {
    panelTest(`updates an open search for ${query} after file paths change`, async () => {
      const { client } = renderPanel();
      await flushTree();
      fireEvent.change(searchField(), { target: { value: query } });
      await flushTree();

      await act(async () => {
        client.setQueryData(
          workspaceFileTreeQueryOptions(TEST_RUNNER_ID, ROOT_PATH, null).queryKey,
          {
            ...TREE,
            entries: [
              ...TREE.entries.filter((item) => item.path !== "src/lib/util.ts"),
              entry("file", `src/lib/${query}-next.ts`),
            ],
          },
        );
      });
      await flushTree();

      expect(searchField()).toHaveProperty("value", query);
      expect(treeRowPaths()).toEqual(["src/", "src/lib/", `src/lib/${query}-next.ts`]);
    });
  }

  panelTest(
    "filters the tree with the shared search field instead of the Pierre Trees input",
    async () => {
      renderPanel();
      await flushTree();
      const shadowRoot = screen.getByLabelText("Workspace file explorer").shadowRoot;
      expect(shadowRoot?.querySelector("[data-file-tree-search-input]")).toBeNull();
      expect(treeRowPaths()).toEqual(["src/", "README.md"]);

      fireEvent.change(searchField(), { target: { value: "util" } });
      await flushTree();

      expect(treeRowPaths()).toEqual(["src/", "src/lib/", "src/lib/util.ts"]);
    },
  );

  panelTest("shows the whole tree again after the clear button or Escape", async () => {
    renderPanel();
    await flushTree();

    fireEvent.change(searchField(), { target: { value: "util" } });
    await flushTree();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await flushTree();
    expect(searchField()).toHaveProperty("value", "");
    expect(treeRowPaths()).toEqual(["src/", "README.md"]);

    fireEvent.change(searchField(), { target: { value: "util" } });
    await flushTree();
    fireEvent.keyDown(searchField(), { key: "Escape" });
    await flushTree();
    expect(searchField()).toHaveProperty("value", "");
    expect(treeRowPaths()).toEqual(["src/", "README.md"]);
  });

  panelTest("closes the working directory copy tooltip when the session view hides", async () => {
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(
      workspaceFileTreeQueryOptions(TEST_RUNNER_ID, ROOT_PATH, null).queryKey,
      TREE,
    );
    const panel = (isShown: boolean) => (
      <ClientConnectionProvider connection={connection}>
        <SessionViewShownContext value={isShown}>
          <TaskExecutionFileExplorerPanel
            model={{
              runnerId: TEST_RUNNER_ID,
              rootPath: ROOT_PATH,
              targetBranch: null,
              unavailableReason: null,
              isActive: false,
              onOpenFile: () => {},
            }}
          />
        </SessionViewShownContext>
      </ClientConnectionProvider>
    );
    const view = render(panel(true));
    const copy = screen.getByRole("button", { name: "Copy working directory" });

    await act(async () => {
      fireEvent.focus(copy);
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Copy working directory");

    view.rerender(panel(false));
    view.rerender(panel(true));

    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
