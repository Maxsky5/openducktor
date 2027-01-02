import type {
  WorkspaceFileTreeEntry,
  WorkspaceFileTreeRefreshInput,
  WorkspaceFileTreeRefreshResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createSerialGate } from "../../effect/serial-gate";
import type {
  MachineSessionFoldersPort,
  SessionFolderError,
} from "../../ports/session-folders-port";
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
} from "./workspace-tree-history";

type FolderView = TreeHistory & { entries: Map<string, WorkspaceFileTreeEntry> };
/**
 * The file tree of a session folder. Each refresh lists the disk, because the folder has no Git
 * index. It compares the list with the last one, so the client gets a patch.
 */
export const createSessionFolderTree = (
  sessionFolders: Pick<MachineSessionFoldersPort, "listEntries">,
) => {
  const views = new Map<string, FolderView>();
  const locks = createSerialGate();

  const readView = (rootPath: string) =>
    Effect.gen(function* () {
      const listed = new Map(
        (yield* sessionFolders.listEntries(rootPath)).map(({ path, kind }) => [
          path,
          { path, kind, size: null, mtimeMs: null, gitStatus: null },
        ]),
      );
      const view = views.get(rootPath);
      if (!view) {
        const context = {
          rootPath,
          gitDirectory: null,
          branch: null,
          head: null,
          targetBranch: null,
          targetRevision: null,
          indexVersion: null,
          sparsePolicy: "none",
        };
        return { ...newTreeHistory(context), entries: listed };
      }
      const changes = new Map<string, TreeChange>();
      for (const path of new Set([...view.entries.keys(), ...listed.keys()])) {
        const before = view.entries.get(path);
        const after = listed.get(path);
        if (!sameEntry(before, after)) changes.set(path, { before, after });
      }
      recordTreeChanges(view, changes);
      view.entries = listed;
      return view;
    });

  const refresh = (
    input: WorkspaceFileTreeRefreshInput,
  ): Effect.Effect<WorkspaceFileTreeRefreshResult, SessionFolderError> => {
    const { rootPath } = input;
    return locks.run(
      rootPath,
      Effect.gen(function* () {
        if (
          input.mode === "incremental" &&
          views.get(rootPath)?.cursor.viewId !== input.base.viewId
        )
          return reset("missing_view");
        const view = yield* readView(rootPath);
        retainView(views, rootPath, view);
        return input.mode === "full"
          ? treeSnapshot(view, view.entries.values())
          : patchSince(view, input.base);
      }),
    );
  };
  return Object.assign(refresh, {
    dispose: () => locks.drain().pipe(Effect.andThen(Effect.sync(() => views.clear()))),
  });
};
