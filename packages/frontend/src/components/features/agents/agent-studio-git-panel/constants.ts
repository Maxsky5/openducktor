import type { DiffScope } from "@openducktor/frontend-core/git/contracts";
import type { FileListViewMode } from "./file-list-view-preference";

/**
 * The letter of a file change, as Git shows it. The icon of a changed file shows its type, so the
 * letter shows the change. A submodule shows its own icon.
 */
export const FILE_STATUS_LETTER = new Map<string, string>([
  ["modified", "M"],
  ["added", "A"],
  ["deleted", "D"],
  ["renamed", "R"],
]);

export const FILE_STATUS_COLOR = new Map<string, string>([
  ["modified", "text-info-muted"],
  ["added", "text-success-muted"],
  ["deleted", "text-destructive-muted"],
  ["renamed", "text-info-muted"],
  ["submodule", "text-info-muted"],
]);

/** The internal views of the Git panel, in display order. */
export type GitPanelTab = DiffScope | "history";

export const GIT_PANEL_TABS: Array<{ tab: GitPanelTab; label: string; testId: string }> = [
  {
    tab: "uncommitted",
    label: "Uncommitted changes",
    testId: "agent-studio-git-diff-scope-uncommitted",
  },
  {
    tab: "target",
    label: "Branch changes",
    testId: "agent-studio-git-diff-scope-target",
  },
  {
    tab: "history",
    label: "History",
    testId: "agent-studio-git-tab-history",
  },
];

export const PRELOAD_DIFF_LIMIT = 12;

/**
 * Minimum height in pixels of the button in a file list row in each view. The row border adds 1px.
 * List view rows have a directory line under the file name. Tree view rows show only the name, so they are shorter.
 * The row height cache also uses it to change known row heights at a view switch.
 */
export const FILE_LIST_ROW_HEIGHT = {
  list: 40,
  tree: 28,
} as const satisfies Record<FileListViewMode, number>;

/** Layout of the button in a file list row. `fileListRowStyle` gives its height and indent. */
export const FILE_LIST_ROW_CLASS_NAME =
  "flex w-full min-w-0 items-center gap-2 py-1 pr-3 text-left text-xs";

/** Minimum height and left padding of a file list row button. The padding is 0.75rem plus 1rem for each directory level. */
export const fileListRowStyle = (viewMode: FileListViewMode, depth: number) => ({
  minHeight: `${FILE_LIST_ROW_HEIGHT[viewMode]}px`,
  paddingLeft: `${0.75 + depth}rem`,
});

/** The ID of the provider failure text, which says why Detect PR is disabled. */
export const DETECT_PR_ERROR_ID = "agent-studio-git-detect-pr-error";
