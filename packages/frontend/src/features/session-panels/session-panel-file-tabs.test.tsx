import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, mock, test } from "bun:test";
import type { WorkspaceFileTree } from "@openducktor/contracts";
import { filesystemQueryKeys } from "@openducktor/frontend-core/queries/filesystem";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { type ReactElement, useEffect } from "react";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import { useFileTabRegistry } from "@/features/file-tabs/file-tab-registry";
import {
  type SessionFileTabs,
  SessionFileTabsContext,
} from "@/features/file-tabs/session-file-tabs-context";
import { editFileTab } from "@/test-utils/file-tab-edits";
import { QueryProvider } from "@/test-utils/query-provider";
import { SessionViewShownContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import {
  createSessionPanelFixture,
  resolvedFileTab,
  resolvedFileTabs,
} from "@/test-utils/session-panel-fixtures";
import { SessionPanel } from "./session-panel";
import { createPanelContentFocusStore } from "./panel-content-focus";
import { fileTabEntry } from "./session-panel-layout";
import type { SessionPanelModel } from "./use-session-panels";

const ROOT = "/repo";
const OWNER = "owner";

const fileTabs = (renderView: SessionFileTabs["renderView"] = () => null): SessionFileTabs => ({
  context: {
    runnerId: TEST_RUNNER_ID,
    rootPath: ROOT,
    targetBranch: null,
    unavailableReason: null,
  },
  renderView,
});

const renderPanel = (
  model: SessionPanelModel,
  tabs: SessionFileTabs = fileTabs(),
  /** The root that the host returns for the tree of `ROOT`. */
  treeRoot = ROOT,
) => {
  const connection = createTestClientConnection();
  const tree: WorkspaceFileTree = {
    rootPath: treeRoot,
    entries: ["src/app.tsx", "src/panel/index.ts", "docs/index.md", "README.md"].map((path) => ({
      kind: "file",
      path,
      size: 1,
      mtimeMs: 1,
      gitStatus: null,
    })),
  };
  connection.queryClient.setQueryData(filesystemQueryKeys.tree(TEST_RUNNER_ID, ROOT, null), tree);
  const ui = (next: SessionPanelModel): ReactElement => (
    <QueryProvider connection={connection}>
      <SessionFileTabsContext value={tabs}>
        <SessionPanel model={next} />
      </SessionFileTabsContext>
    </QueryProvider>
  );
  const view = render(ui(model));
  return { ...view, rerender: (next: SessionPanelModel) => view.rerender(ui(next)) };
};

describe("file tabs in a session panel", () => {
  test("labels each tab with its file name, and adds the folder when two names match", () => {
    const tabs = resolvedFileTabs([
      fileTabEntry({ rootPath: ROOT, relativePath: "src/panel/index.ts" }, false),
      fileTabEntry({ rootPath: ROOT, relativePath: "docs/index.md" }, false),
      fileTabEntry({ rootPath: ROOT, relativePath: "src/index.ts" }, true),
    ]);
    renderPanel(
      createSessionPanelFixture({
        tabs,
        selectedTabId: tabs[0]?.id ?? null,
        ownerKey: OWNER,
      }),
    );

    expect(screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "index.ts, panel",
      "index.md",
      "index.ts, src, preview",
    ]);
    expect(screen.getByRole("tab", { name: "index.ts, src, preview" }).innerHTML).toContain(
      "italic",
    );
  });

  test("a hidden session view mounts no file editor, so one editor shows the shared state", () => {
    const tab = resolvedFileTab({ rootPath: ROOT, relativePath: "src/app.tsx" }, false);
    const renderView = mock(() => <p>File view</p>);
    const view = render(
      <QueryProvider>
        <SessionViewShownContext value={false}>
          <SessionFileTabsContext value={fileTabs(renderView)}>
            <SessionPanel
              model={createSessionPanelFixture({
                tabs: [tab],
                selectedTabId: tab.id,
                ownerKey: OWNER,
              })}
            />
          </SessionFileTabsContext>
        </SessionViewShownContext>
      </QueryProvider>,
    );
    try {
      expect(renderView).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  test("a file tab view keeps its mount while its view key stays", () => {
    let mounts = 0;
    function View({ path }: { path: string }) {
      useEffect(() => {
        mounts += 1;
      }, []);
      return <p data-testid="file-view">{path}</p>;
    }
    const tabs = fileTabs(({ tab }) => <View path={tab.file.relativePath} />);
    const modelFor = (relativePath: string) => {
      const tab = { ...resolvedFileTab({ rootPath: ROOT, relativePath }, true), viewKey: "view:1" };
      return createSessionPanelFixture({ tabs: [tab], selectedTabId: tab.id, ownerKey: OWNER });
    };
    const view = renderPanel(modelFor("a.ts"), tabs);

    view.rerender(modelFor("b.ts"));

    expect(screen.getByTestId("file-view").textContent).toBe("b.ts");
    expect(mounts).toBe(1);
  });

  test("keeps a preview tab on a double-click and from its menu", () => {
    const onKeepFile = mock((_entryId: string) => {});
    const tab = resolvedFileTab({ rootPath: ROOT, relativePath: "src/app.tsx" }, true);
    renderPanel(
      createSessionPanelFixture({
        tabs: [tab],
        selectedTabId: tab.id,
        ownerKey: OWNER,
        onKeepFile,
      }),
    );

    fireEvent.doubleClick(screen.getByRole("tab", { name: "app.tsx, preview" }));
    fireEvent.contextMenu(screen.getByRole("tab", { name: "app.tsx, preview" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Keep open" }));

    expect(onKeepFile.mock.calls).toEqual([[tab.id], [tab.id]]);
  });

  test("marks a tab whose file has unsaved edits", () => {
    const file = { rootPath: ROOT, relativePath: "src/app.tsx" };
    const tab = resolvedFileTab(file, false);
    let report = () => {};
    function Reporter(): null {
      const registry = useFileTabRegistry();
      report = () => editFileTab(registry, OWNER, file);
      return null;
    }
    const tabs = fileTabs(() => <Reporter />);
    renderPanel(
      createSessionPanelFixture({ tabs: [tab], selectedTabId: tab.id, ownerKey: OWNER }),
      tabs,
    );
    expect(screen.getByRole("tab").getAttribute("aria-label")).toBe("app.tsx");

    act(() => report());

    expect(screen.getByRole("tab").getAttribute("aria-label")).toBe("app.tsx, unsaved changes");
    expect(taskExecutionSelectedFileKey(file)).toBe(JSON.stringify([ROOT, "src/app.tsx"]));
  });

  test("searches the files of the session in a New tab, and opens the picked file", () => {
    const onPickFile = mock((_file: { rootPath: string; relativePath: string }) => {});
    renderPanel(
      createSessionPanelFixture({
        tabs: [{ id: "new_tab:right", kind: "new_tab" }],
        selectedTabId: "new_tab:right",
        launcher: [{ kind: "diffs", disabledReason: null }],
        onPickFile,
      }),
    );
    const field = screen.getByRole("combobox", { name: "Search files" });
    expect(screen.getByRole("button", { name: "Diffs" })).toBeDefined();

    fireEvent.change(field, { target: { value: "index" } });

    expect(screen.queryByRole("button", { name: "Diffs" })).toBeNull();
    const options = screen.getAllByRole("option");
    // The highlighted row shows that Enter opens it.
    expect(options.map((option) => option.textContent)).toEqual([
      "index.mddocs↵",
      "index.tssrc/panel",
    ]);
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onPickFile.mock.calls).toEqual([
      [{ rootPath: ROOT, relativePath: "src/panel/index.ts" }],
    ]);

    fireEvent.change(field, { target: { value: "zzz" } });
    expect(screen.getByRole("status").textContent).toBe("No files match “zzz”");

    fireEvent.keyDown(field, { key: "Escape" });
    expect(field instanceof HTMLInputElement ? field.value : null).toBe("");
    expect(screen.getByRole("button", { name: "Diffs" })).toBeDefined();
  });

  test("marks the matched characters in the folder of a file too", () => {
    renderPanel(
      createSessionPanelFixture({
        tabs: [{ id: "new_tab:right", kind: "new_tab" }],
        selectedTabId: "new_tab:right",
      }),
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Search files" }), {
      target: { value: "pindex" },
    });

    const [option] = screen.getAllByRole("option");
    expect(option?.textContent).toBe("index.tssrc/panel↵");
    expect([...(option?.querySelectorAll("mark") ?? [])].map((mark) => mark.textContent)).toEqual([
      "index",
      "p",
    ]);
  });

  test("opens a picked file in the root that the host read", () => {
    const onPickFile = mock((_file: { rootPath: string; relativePath: string }) => {});
    renderPanel(
      createSessionPanelFixture({
        tabs: [{ id: "new_tab:right", kind: "new_tab" }],
        selectedTabId: "new_tab:right",
        onPickFile,
      }),
      fileTabs(),
      "/private/repo",
    );
    const field = screen.getByRole("combobox", { name: "Search files" });

    fireEvent.change(field, { target: { value: "readme" } });
    fireEvent.keyDown(field, { key: "Enter" });

    expect(onPickFile.mock.calls).toEqual([
      [{ rootPath: "/private/repo", relativePath: "README.md" }],
    ]);
  });

  test("Enter of an input method picks its text and opens no file", () => {
    const onPickFile = mock((_file: { rootPath: string; relativePath: string }) => {});
    renderPanel(
      createSessionPanelFixture({
        tabs: [{ id: "new_tab:right", kind: "new_tab" }],
        selectedTabId: "new_tab:right",
        onPickFile,
      }),
    );
    const field = screen.getByRole("combobox", { name: "Search files" });

    fireEvent.change(field, { target: { value: "index" } });
    fireEvent.keyDown(field, { key: "ArrowDown", isComposing: true });
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });

    expect(onPickFile).not.toHaveBeenCalled();
    expect(screen.getAllByRole("option")[0]?.getAttribute("aria-selected")).toBe("true");
  });

  test("Enter opens nothing when the current text matches no file", () => {
    const onPickFile = mock((_file: { rootPath: string; relativePath: string }) => {});
    renderPanel(
      createSessionPanelFixture({
        tabs: [{ id: "new_tab:right", kind: "new_tab" }],
        selectedTabId: "new_tab:right",
        onPickFile,
      }),
    );
    const field = screen.getByRole("combobox", { name: "Search files" });

    fireEvent.change(field, { target: { value: "readme" } });
    fireEvent.change(field, { target: { value: "zzz" } });
    fireEvent.keyDown(field, { key: "Enter" });

    expect(onPickFile).not.toHaveBeenCalled();
  });

  test("moves keyboard focus into the search field when the user opens a New tab", () => {
    const contentFocus = createPanelContentFocusStore();
    contentFocus.request("new_tab:right");
    renderPanel(
      createSessionPanelFixture({
        tabs: [{ id: "new_tab:right", kind: "new_tab" }],
        selectedTabId: "new_tab:right",
        contentFocus,
      }),
    );

    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Search files" }));
    expect(contentFocus.read()).toBeNull();
  });
});
