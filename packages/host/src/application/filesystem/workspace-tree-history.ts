import type {
  WorkspaceFileTreeContext,
  WorkspaceFileTreeCursor,
  WorkspaceFileTreeEntry,
  WorkspaceFileTreeRefreshResult,
} from "@openducktor/contracts";
import { compareWorkspacePaths } from "./workspace-files-projection";

export type TreeChange = {
  before: WorkspaceFileTreeEntry | undefined;
  after: WorkspaceFileTreeEntry | undefined;
};
/** The recent changes of a retained tree, so a client with an earlier revision gets a patch. */
export type TreeHistory = {
  context: WorkspaceFileTreeContext;
  cursor: WorkspaceFileTreeCursor;
  journal: { revision: number; changes: Map<string, TreeChange> }[];
  journalSize: number;
  retainedFrom: number;
};
export type TreePatchHistory = Pick<TreeHistory, "context" | "cursor" | "journal" | "retainedFrom">;
export type TreeReset = Extract<WorkspaceFileTreeRefreshResult, { kind: "reset_required" }>;

export const newTreeHistory = (context: WorkspaceFileTreeContext): TreeHistory => ({
  context,
  cursor: { viewId: crypto.randomUUID(), revision: 0 },
  journal: [],
  journalSize: 0,
  retainedFrom: 0,
});

/** Adds one revision for a set of changes, and drops the oldest revisions above the limit. */
export const recordTreeChanges = (history: TreeHistory, changes: Map<string, TreeChange>) => {
  if (!changes.size) return;
  history.cursor = { ...history.cursor, revision: history.cursor.revision + 1 };
  history.journal.push({ revision: history.cursor.revision, changes });
  history.journalSize += changes.size;
  while (history.journal.length > 32 || history.journalSize > 10_000) {
    const oldest = history.journal.shift()!;
    history.journalSize -= oldest.changes.size;
    history.retainedFrom = oldest.revision;
  }
};

export const sameEntry = (
  a: WorkspaceFileTreeEntry | undefined,
  b: WorkspaceFileTreeEntry | undefined,
): boolean =>
  a === b ||
  (a !== undefined && b !== undefined && a.kind === b.kind && a.gitStatus === b.gitStatus);
const orderedEntries = (entries: Iterable<WorkspaceFileTreeEntry>): WorkspaceFileTreeEntry[] =>
  [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    return compareWorkspacePaths(a.path, b.path);
  });
export const treeSnapshot = (
  { context, cursor }: TreePatchHistory,
  entries: Iterable<WorkspaceFileTreeEntry>,
): WorkspaceFileTreeRefreshResult => ({
  kind: "snapshot",
  rootPath: context.rootPath,
  context,
  cursor,
  entries: orderedEntries(entries),
});
export const reset = (
  reason: "missing_view" | "expired_revision" | "context_changed",
): TreeReset => ({
  kind: "reset_required",
  reason,
});
export const patchSince = (
  view: TreePatchHistory,
  base: WorkspaceFileTreeCursor,
): WorkspaceFileTreeRefreshResult => {
  if (base.viewId !== view.cursor.viewId) return reset("missing_view");
  if (base.revision < view.retainedFrom || base.revision > view.cursor.revision)
    return reset("expired_revision");
  const net = new Map<string, TreeChange>();
  for (const item of view.journal) {
    if (item.revision <= base.revision) continue;
    for (const [path, change] of item.changes) {
      const prior = net.get(path);
      net.set(path, { before: prior ? prior.before : change.before, after: change.after });
    }
  }
  const upserts: WorkspaceFileTreeEntry[] = [],
    removals: string[] = [];
  for (const [path, change] of net) {
    if (sameEntry(change.before, change.after)) continue;
    if (change.after) upserts.push(change.after);
    else removals.push(path);
  }
  const common = {
    rootPath: view.context.rootPath,
    context: view.context,
    base,
    cursor: view.cursor,
  };
  return upserts.length || removals.length
    ? { kind: "patch", ...common, upserts, removals }
    : { kind: "unchanged", ...common };
};

const MAX_VIEWS = 8;
/** Keeps the newest view of each tree, and drops the view that was not used for the longest time. */
export const retainView = <View>(views: Map<string, View>, key: string, view: View): void => {
  views.delete(key);
  views.set(key, view);
  while (views.size > MAX_VIEWS) views.delete(views.keys().next().value!);
};
