import { ShortcutScope } from "@/features/shortcuts/shortcut-controls";
import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import type { WorkspaceFileTreeEntry } from "@openducktor/contracts";
import type {
  ContextMenuItem as FileTreeContextMenuItem,
  ContextMenuOpenContext as FileTreeContextMenuOpenContext,
  TreeThemeInput,
} from "@pierre/trees";
import {
  type FileActionTarget,
  fileActionTarget,
} from "@/features/file-actions/file-action-target";
import { FloatingFileMenu } from "@/features/file-actions/floating-file-menu";
import { prepareFileTreeInput, themeToTreeStyles } from "@pierre/trees";
import { FileTree, useFileTree, useFileTreeSearch } from "@pierre/trees/react";
import { useQuery } from "@tanstack/react-query";
import {
  type CSSProperties,
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useTheme } from "@/components/layout/theme-provider";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import { ToolbarSearchField } from "@/components/ui/search-field";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { workspaceFileTreeQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import {
  buildTaskExecutionFileTreeGitStatusEntries,
  buildTaskExecutionFileTreeInputPaths,
  resolveTaskExecutionFileTreeSelectionEntry,
  type TaskExecutionFileExplorerPanelModel,
  type TaskExecutionSelectedFile,
} from "./task-execution-file-explorer-model";

const EMPTY_TREE_INPUT = prepareFileTreeInput([]);

const TREE_THEME_BY_MODE = {
  light: {
    name: "openducktor-light",
    type: "light",
    bg: "var(--panel)",
    fg: "var(--foreground)",
    colors: {
      focusBorder: "var(--ring)",
      "list.activeSelectionBackground": "var(--selected-surface)",
      "list.activeSelectionForeground": "var(--foreground)",
      "list.focusBackground": "var(--selected-surface)",
      "list.hoverBackground": "var(--muted)",
      "sideBar.background": "var(--panel)",
      "sideBar.foreground": "var(--foreground)",
      "sideBarSectionHeader.background": "var(--muted)",
      "sideBarSectionHeader.foreground": "var(--foreground)",
    },
  },
  dark: {
    name: "openducktor-dark",
    type: "dark",
    bg: "var(--panel)",
    fg: "var(--foreground)",
    colors: {
      focusBorder: "var(--ring)",
      "list.activeSelectionBackground": "var(--selected-surface)",
      "list.activeSelectionForeground": "var(--foreground)",
      "list.focusBackground": "var(--selected-surface)",
      "list.hoverBackground": "var(--muted)",
      "sideBar.background": "var(--panel)",
      "sideBar.foreground": "var(--foreground)",
      "sideBarSectionHeader.background": "var(--muted)",
      "sideBarSectionHeader.foreground": "var(--foreground)",
    },
  },
} satisfies Record<"light" | "dark", TreeThemeInput>;

type TreeCssProperties = CSSProperties & Record<`--trees-${string}`, string>;
const treeStylesForTheme = (theme: "light" | "dark"): TreeCssProperties => ({
  ...themeToTreeStyles(TREE_THEME_BY_MODE[theme]),
  "--trees-bg-override": TREE_THEME_BY_MODE[theme].bg,
  "--trees-fg-override": "var(--foreground)",
  "--trees-border-color-override": "var(--border)",
  "--trees-selected-bg-override": "var(--selected-surface)",
  "--trees-selected-fg-override": "var(--foreground)",
  height: "100%",
});

const buildEntriesByPath = (
  entries: readonly WorkspaceFileTreeEntry[] | undefined,
): Map<string, WorkspaceFileTreeEntry> => {
  const byPath = new Map<string, WorkspaceFileTreeEntry>();
  for (const entry of entries ?? []) {
    byPath.set(entry.path, entry);
  }
  return byPath;
};

type SelectionContextRef = {
  entriesByPath: Map<string, WorkspaceFileTreeEntry>;
  rootPath: string | null;
  onOpenFile: (file: TaskExecutionSelectedFile) => void;
};

type FileTreeModel = ReturnType<typeof useFileTree>["model"];

const clearFileTreeSelection = (
  fileTree: FileTreeModel,
  entriesByPath: ReadonlyMap<string, WorkspaceFileTreeEntry>,
): void => {
  for (const selectedPath of fileTree.getSelectedPaths()) {
    const selectedEntry = resolveTaskExecutionFileTreeSelectionEntry(selectedPath, entriesByPath);
    fileTree.getItem(selectedEntry?.path ?? selectedPath)?.deselect();
  }
};

/**
 * Opens the file that the user selected in the tree, then clears the selection, so each click
 * opens a file, also a second click on the same row.
 */
const openSelectedTreeFile = (
  fileTree: FileTreeModel,
  selectedPath: string | undefined,
  context: SelectionContextRef,
): void => {
  if (!selectedPath) {
    return;
  }
  const entry = resolveTaskExecutionFileTreeSelectionEntry(selectedPath, context.entriesByPath);
  if (!context.rootPath || entry?.kind !== "file") {
    return;
  }
  clearFileTreeSelection(fileTree, context.entriesByPath);
  context.onOpenFile({ rootPath: context.rootPath, relativePath: entry.path });
};

/**
 * The file menu of a file row. A right-click focuses the row, but it does not select or open the
 * file. A folder row has no menu, so its request closes at once.
 */
function FileTreeRowMenu({
  item,
  context,
  target,
}: {
  item: FileTreeContextMenuItem;
  context: FileTreeContextMenuOpenContext;
  /** The file of the row, or null for a folder row. */
  target: FileActionTarget | null;
}): ReactElement | null {
  const hasMenu = target !== null;
  useEffect(() => {
    if (!hasMenu) context.close();
  }, [context, hasMenu]);
  if (!target) return null;
  const { anchorRect } = context;
  return (
    <FloatingFileMenu
      // A right-click on another row reuses this menu, so a new key places it at that row.
      key={`${item.path}:${anchorRect.left}:${anchorRect.top}`}
      anchor={{
        x: anchorRect.left,
        y: anchorRect.top,
        width: anchorRect.width,
        height: anchorRect.height,
      }}
      source={{ kind: "file", target }}
      label={`Actions for ${item.name}`}
      onClose={() => context.close()}
      contentProps={{ "data-file-tree-context-menu-root": "true" }}
    />
  );
}

function FileExplorerUnavailableState({ message }: { message: string }): ReactElement {
  return (
    <div className="flex h-full min-h-0 items-center justify-center p-4 text-center text-sm text-muted-foreground">
      {message}
    </div>
  );
}

function FileExplorerRootPathHeader({ rootPath }: { rootPath: string }): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard({
    successMessage: "Working directory copied",
    errorLogContext: "TaskExecutionFileExplorerPanel.copyWorkingDirectory",
  });

  const copyWorkingDirectory = useCallback(() => {
    void copyToClipboard(rootPath);
  }, [copyToClipboard, rootPath]);
  const root = useRef<HTMLDivElement>(null);
  const shortcutOwner = useLocalShortcuts(root, [
    { id: "file-copy-path" as const, run: copyWorkingDirectory },
  ]);

  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <div ref={root} className="border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5">
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-medium leading-3 text-muted-foreground">
              Working dir
            </div>
            <code
              className="block min-w-0 truncate font-mono text-[11px] leading-4 text-foreground"
              title={rootPath}
              data-testid="task-execution-file-explorer-root-path"
            >
              {rootPath}
            </code>
          </div>
          <CopyIconButton
            shortcutId="file-copy-path"
            copied={copied}
            ariaLabel="Copy working directory"
            tooltipLabel={copied ? "Copied" : "Copy working directory"}
            dataTestId="task-execution-file-explorer-copy-root-path"
            className="size-6 shrink-0 border-transparent bg-transparent hover:bg-muted"
            onClick={copyWorkingDirectory}
          />
        </div>
      </div>
    </ShortcutScope>
  );
}

export function TaskExecutionFileExplorerPanel({
  model: {
    runnerId,
    rootPath: requestedRootPath,
    workspaceSession,
    targetBranch,
    branchKey,
    unavailableReason,
    isActive,
    onOpenFile,
  },
}: {
  model: TaskExecutionFileExplorerPanelModel;
}): ReactElement {
  const {
    data: treeData,
    error: treeError,
    isError: isTreeError,
    isLoading: isTreeLoading,
  } = useQuery({
    ...workspaceFileTreeQueryOptions(
      runnerId,
      requestedRootPath,
      targetBranch,
      branchKey,
      workspaceSession ? { kind: "chat", session: workspaceSession } : undefined,
    ),
    enabled: isActive,
  });
  const resolvedRootPath = treeData?.rootPath ?? null;
  const rootPath = resolvedRootPath ?? requestedRootPath;
  const { appearance } = useTheme();
  const treeStyle = useMemo(() => treeStylesForTheme(appearance), [appearance]);
  const entriesByPath = useMemo(() => buildEntriesByPath(treeData?.entries), [treeData?.entries]);
  const gitStatusEntries = useMemo(
    () => buildTaskExecutionFileTreeGitStatusEntries(treeData?.entries),
    [treeData?.entries],
  );
  const fileTreeInputPaths = useMemo(
    () => buildTaskExecutionFileTreeInputPaths(treeData?.entries),
    [treeData?.entries],
  );
  const appliedPathsRef = useRef<{ rootPath: string | null; paths: readonly string[] } | null>(
    null,
  );
  const selectionRef = useRef<SelectionContextRef>({
    entriesByPath,
    rootPath,
    onOpenFile,
  });
  const previousRootPathRef = useRef(rootPath);

  // The panel renders its own search field, so the file explorer and the git panel share one look.
  const { model: fileTree } = useFileTree({
    preparedInput: EMPTY_TREE_INPUT,
    initialExpansion: "closed",
    fileTreeSearchMode: "hide-non-matches",
    icons: "complete",
    gitStatus: [],
  });
  const search = useFileTreeSearch(fileTree);
  const searchFieldId = useId();
  const preparedInput = useMemo(
    () => (treeData ? prepareFileTreeInput(fileTreeInputPaths) : null),
    [fileTreeInputPaths, treeData],
  );

  useLayoutEffect(() => {
    selectionRef.current = {
      entriesByPath,
      rootPath: treeData?.rootPath ?? requestedRootPath,
      onOpenFile,
    };
  }, [entriesByPath, onOpenFile, requestedRootPath, treeData?.rootPath]);

  useEffect(() => {
    // Each deselect of the selection clear tells the listener at once, such as after Ctrl+A.
    let isOpening = false;
    return fileTree.subscribe(() => {
      if (isOpening) return;
      isOpening = true;
      try {
        const selectedPath = fileTree.getSelectedPaths().at(-1);
        openSelectedTreeFile(fileTree, selectedPath, selectionRef.current);
      } finally {
        isOpening = false;
      }
    });
  }, [fileTree]);

  useEffect(() => {
    if (!preparedInput) {
      // A full refresh can drop cached data. Keep folder state until the next tree arrives.
      if (requestedRootPath !== null) return;
      appliedPathsRef.current = null;
      fileTree.resetPaths({ preparedInput: EMPTY_TREE_INPUT });
      fileTree.setGitStatus([]);
      return;
    }

    const applied = appliedPathsRef.current;
    if (
      applied?.rootPath === rootPath &&
      applied.paths.length === fileTreeInputPaths.length &&
      applied.paths.every((path, index) => path === fileTreeInputPaths[index])
    )
      return;
    if (applied?.rootPath === rootPath) {
      const oldPaths = new Set(applied.paths);
      const newPaths = new Set(fileTreeInputPaths);
      fileTree.batch([
        ...applied.paths
          .filter((path) => !newPaths.has(path))
          // Remove children first so each directory is empty when it is removed.
          .sort((left, right) => right.length - left.length)
          .map((path) => ({ type: "remove" as const, path })),
        ...fileTreeInputPaths
          .filter((path) => !oldPaths.has(path))
          .map((path) => ({ type: "add" as const, path })),
      ]);
    } else {
      fileTree.setSearch(null);
      fileTree.resetPaths({ preparedInput });
    }
    appliedPathsRef.current = { rootPath, paths: fileTreeInputPaths };
    fileTree.setIcons("complete");
  }, [fileTree, preparedInput, fileTreeInputPaths, rootPath, requestedRootPath]);

  useEffect(() => {
    fileTree.setGitStatus(gitStatusEntries);
  }, [fileTree, gitStatusEntries, preparedInput]);

  useEffect(() => {
    const currentRootPath = treeData?.rootPath ?? requestedRootPath;
    if (previousRootPathRef.current === currentRootPath) {
      return;
    }
    previousRootPathRef.current = currentRootPath;
    fileTree.setSearch(null);
  }, [fileTree, requestedRootPath, treeData?.rootPath]);

  if (unavailableReason) {
    return <FileExplorerUnavailableState message={unavailableReason} />;
  }

  if (rootPath === null) {
    return <FileExplorerUnavailableState message="No repository is selected." />;
  }

  if (isTreeError) {
    return <FileExplorerUnavailableState message={errorMessage(treeError)} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <FileExplorerRootPathHeader rootPath={rootPath} />
      <div className="min-h-0 flex-1 overflow-hidden py-2.5">
        {isTreeLoading ? (
          <FileExplorerUnavailableState message="Loading files..." />
        ) : fileTreeInputPaths.length === 0 ? (
          <FileExplorerUnavailableState message="No files found." />
        ) : (
          <div className="flex h-full min-h-0 flex-col gap-2.5">
            <div className="px-3">
              <ToolbarSearchField
                id={searchFieldId}
                label="Search files"
                value={search.value}
                placeholder="Search files"
                onValueChange={(value) => search.setValue(value === "" ? null : value)}
              />
            </div>
            <FileTree
              model={fileTree}
              style={treeStyle}
              className="min-h-0 flex-1"
              aria-label="Workspace file explorer"
              renderContextMenu={(item, context) => {
                const entry = resolveTaskExecutionFileTreeSelectionEntry(item.path, entriesByPath);
                return (
                  <FileTreeRowMenu
                    item={item}
                    context={context}
                    target={
                      runnerId && entry?.kind === "file"
                        ? fileActionTarget(
                            runnerId,
                            { rootPath, relativePath: entry.path },
                            workspaceSession,
                          )
                        : null
                    }
                  />
                );
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
