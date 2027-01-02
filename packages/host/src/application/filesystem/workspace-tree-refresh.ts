import type {
  WorkspaceFileTreeContext,
  WorkspaceFileTreeEntry,
  WorkspaceFileTreeRefreshInput,
  WorkspaceFileTreeRefreshResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError, type HostValidationErrorAggregate } from "../../effect/host-errors";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type {
  MachineGitPort,
  GitChangedFile,
  GitFileStatus,
  GitFileListEntry,
  GitPortError,
} from "../../ports/git-port";
import {
  canonicalizeWorkspaceRoot,
  requireWorkspaceCheckout,
  workspaceFileValidationError,
} from "./workspace-file-access";
import { toWorkspaceRelativeGitPath } from "./workspace-files-paths";
import { buildWorkspaceTree } from "./workspace-files-projection";
import {
  newTreeHistory,
  patchSince,
  recordTreeChanges,
  reset,
  retainView,
  sameEntry,
  treeSnapshot,
  type TreeChange,
  type TreeHistory,
  type TreePatchHistory,
  type TreeReset,
} from "./workspace-tree-history";
import { topPaths, inRegion, parentPath, WorkspaceTreeIndex } from "./workspace-tree-index";
import { createSerialGate } from "../../effect/serial-gate";

const loadWorkspaceFileEntries = (git: Pick<MachineGitPort, "listFiles">, rootPath: string) =>
  git.listFiles(rootPath).pipe(
    Effect.mapError((cause) =>
      workspaceFileValidationError(cause, `Unable to list Git files for '${rootPath}'.`, {
        rootPath,
      }),
    ),
  );

type TreeGit = Pick<
  MachineGitPort,
  | "getFileTreeContext"
  | "listFileRegions"
  | "readCheckout"
  | "getStatus"
  | "listChangedFiles"
  | "listFiles"
>;
type View = {
  inventory: WorkspaceTreeIndex<GitFileListEntry>;
  visible: WorkspaceTreeIndex<WorkspaceFileTreeEntry>;
  statuses: GitFileStatus[];
  comparison: GitChangedFile[];
} & TreeHistory;
/** Share reads by refresh ID, lock each root, and drop retained views on shutdown. */
export const createWorkspaceTreeRefresh = (filesystem: FilesystemPort, git: TreeGit) => {
  const views = new Map<string, View>();
  let disposed = false;
  const locks = createSerialGate();
  type Operation = {
    read: Effect.Effect<WorkspaceFileTreeRefreshResult, HostValidationErrorAggregate>;
    settled: boolean;
    contextKey: string;
    viewId?: string;
    history?: TreePatchHistory;
  };
  const requests = new Map<string, Operation>();
  const pruneRequests = () => {
    for (const [key, operation] of requests) {
      if (!operation.settled) continue;
      if (
        (operation.viewId && views.get(operation.contextKey)?.cursor.viewId !== operation.viewId) ||
        requests.size > 64
      )
        requests.delete(key);
    }
  };

  const refresh = (input: WorkspaceFileTreeRefreshInput) =>
    Effect.gen(function* () {
      if (disposed)
        return yield* new HostValidationError({
          message: "Workspace file service has stopped. Restart the host to refresh files.",
        });
      const root = yield* canonicalizeWorkspaceRoot(filesystem, input.rootPath);
      const key = JSON.stringify([root, input.targetBranch ?? null]);
      // Full and incremental reads cache different response forms.
      const requestKey = JSON.stringify([key, input.refreshId, input.mode]);
      const existing = requests.get(requestKey);
      if (existing) {
        const result = yield* existing.read;
        return input.mode === "incremental" && existing.history
          ? patchSince(existing.history, input.base)
          : result;
      }
      const needsFull = input.mode === "full" && views.has(key);
      const run = locks
        .run(
          key,
          Effect.gen(function* () {
            if (disposed)
              return yield* new HostValidationError({
                message: "Workspace file service has stopped. Restart the host to refresh files.",
              });
            const view = views.get(key);
            if (input.mode === "incremental" && (!view || view.cursor.viewId !== input.base.viewId))
              return reset("missing_view");
            const context = yield* git.getFileTreeContext(root, input.targetBranch);
            if (input.mode === "incremental" && view && !sameContext(context, view.context))
              return reset("context_changed");
            // The Git panel and the chat directory check of this refresh read the same checkout.
            const readContext = { refreshId: input.refreshId };
            const repositoryRoot = yield* requireWorkspaceCheckout(git, root, readContext);
            const needsSnapshot = !view || needsFull || !sameContext(context, view.context);
            // Inventory reads can take time. Read Git badges after that inventory.
            const files = needsSnapshot ? yield* loadWorkspaceFileEntries(git, root) : [];
            // Earlier Git captures can miss unstaged edits without changing this context.
            const [statuses, comparison] = yield* Effect.all(
              [
                git.getStatus(root),
                input.targetBranch
                  ? git.listChangedFiles(root, input.targetBranch)
                  : Effect.succeed([]),
              ],
              { concurrency: "unbounded" },
            );
            if (needsSnapshot) {
              const tree = yield* buildWorkspaceTree(
                filesystem,
                repositoryRoot,
                root,
                files,
                statuses,
                comparison,
              );
              const closing = yield* git.getFileTreeContext(root, input.targetBranch);
              if (!sameContext(context, closing)) return reset("context_changed");
              const inventory = new WorkspaceTreeIndex<GitFileListEntry>();
              const visible = new WorkspaceTreeIndex<WorkspaceFileTreeEntry>();
              for (const entry of files) inventory.set(entry);
              for (const entry of tree.entries) visible.set(entry);
              const fresh: View = {
                ...newTreeHistory(context),
                inventory,
                visible,
                statuses,
                comparison,
              };
              retainView(views, key, fresh);
              return fresh;
            }

            const resetResult = yield* updateTree(
              filesystem,
              git,
              view,
              root,
              repositoryRoot,
              statuses,
              comparison,
            );
            if (resetResult) return resetResult;
            retainView(views, key, view);
            return view;
          }).pipe(
            Effect.map((result): WorkspaceFileTreeRefreshResult => {
              if ("kind" in result) return result;
              operation.viewId = result.cursor.viewId;
              if (input.mode === "full")
                return treeSnapshot(result, result.visible.entries.values());
              // Keep this revision's history before another refresh changes or prunes the view.
              operation.history = {
                context: result.context,
                cursor: result.cursor,
                journal: [...result.journal],
                retainedFrom: result.retainedFrom,
              };
              return patchSince(operation.history, input.base);
            }),
          ),
        )
        .pipe(
          Effect.mapError((cause) =>
            workspaceFileValidationError(
              cause,
              `Unable to refresh workspace files: ${cause.message}`,
              { rootPath: root },
            ),
          ),
        );
      const operation: Operation = { read: run, settled: false, contextKey: key };
      operation.read = Effect.runSync(
        Effect.cached(
          run.pipe(
            Effect.ensuring(
              Effect.sync(() => {
                operation.settled = true;
                pruneRequests();
              }),
            ),
          ),
        ),
      );
      requests.set(requestKey, operation);
      pruneRequests();
      return yield* operation.read;
    });
  return Object.assign(refresh, {
    dispose: () =>
      Effect.gen(function* () {
        disposed = true;
        yield* locks.drain();
        views.clear();
        requests.clear();
      }),
  });
};

const sameContext = (a: WorkspaceFileTreeContext, b: WorkspaceFileTreeContext): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
/** Keep the retained view unchanged until all reads pass in the same Git context. */
const updateTree = (
  filesystem: FilesystemPort,
  git: TreeGit,
  view: View,
  root: string,
  repositoryRoot: string,
  statuses: GitFileStatus[],
  comparison: GitChangedFile[],
): Effect.Effect<void | TreeReset, GitPortError> =>
  Effect.gen(function* () {
    const context = view.context;
    const affected = new Set<string>();
    const workspacePath = (path: string) =>
      toWorkspaceRelativeGitPath(filesystem, repositoryRoot, root, path);
    for (const record of [...view.statuses, ...view.comparison, ...statuses, ...comparison]) {
      for (const raw of [record.path, record.originalPath]) {
        if (!raw) continue;
        const path = workspacePath(raw);
        if (!path) continue;
        affected.add(path);
        let parent = parentPath(path);
        while (parent) {
          if (view.inventory.entries.has(parent)) affected.add(parent);
          parent = parentPath(parent);
        }
      }
    }
    const regions = topPaths(affected);
    const regionSet = new Set(regions);
    const files = yield* git.listFileRegions(root, regions);
    // Keep both rename paths when only the old path lies inside this root.
    const changesInRegions = <A extends GitChangedFile>(records: A[]): A[] =>
      records.filter((record) => {
        const path = workspacePath(record.path),
          original = record.originalPath ? workspacePath(record.originalPath) : null;
        return (
          (path !== null && inRegion(path, regionSet)) ||
          (original !== null && inRegion(original, regionSet))
        );
      });
    const tree = yield* buildWorkspaceTree(
      filesystem,
      repositoryRoot,
      root,
      files,
      changesInRegions(statuses),
      changesInRegions(comparison),
    );
    const closing = yield* git.getFileTreeContext(root, context.targetBranch ?? undefined);
    if (!sameContext(context, closing)) return reset("context_changed");

    // Change the indexes only after all reads pass and the context still matches.
    const replacements = new Map(tree.entries.map((entry) => [entry.path, entry]));
    const changes = new Map<string, TreeChange>();
    const stage = (path: string, after: WorkspaceFileTreeEntry | undefined) => {
      const before = view.visible.entries.get(path);
      if (!sameEntry(before, after)) changes.set(path, { before, after });
    };
    const parents = new Set<string>();
    for (const region of regions) {
      for (const old of view.visible.subtree(region)) stage(old.path, replacements.get(old.path));
      for (const old of view.inventory.subtree(region)) view.inventory.delete(old.path);
      let parent = parentPath(region);
      while (parent) {
        parents.add(parent);
        parent = parentPath(parent);
      }
    }
    for (const entry of files) view.inventory.set(entry);
    for (const entry of tree.entries) {
      if (inRegion(entry.path, regionSet)) stage(entry.path, entry);
      else parents.add(entry.path);
    }
    for (const [path, change] of changes) {
      if (change.after) view.visible.set(change.after);
      else view.visible.delete(path);
    }
    for (const path of [...parents].sort((a, b) => b.length - a.length)) {
      const before = view.visible.entries.get(path);
      const after = view.visible.children.get(path)?.size
        ? (before ?? {
            path,
            kind: "directory" as const,
            size: null,
            mtimeMs: null,
            gitStatus: null,
          })
        : undefined;
      if (!sameEntry(before, after)) {
        changes.set(path, { before, after });
        if (after) view.visible.set(after);
        else view.visible.delete(path);
      }
    }
    view.statuses = statuses;
    view.comparison = comparison;
    recordTreeChanges(view, changes);
  });
