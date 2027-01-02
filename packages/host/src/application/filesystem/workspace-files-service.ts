import {
  isNoProjectWorkspace,
  type WorkspaceFileDownload,
  type WorkspaceFileDownloadInput,
  type WorkspaceFileTreeRefreshInput,
  type WorkspaceFileTreeRefreshResult,
  type WorkspaceTextFileReadResult,
  type WorkspaceTextFileReadInput,
  type WorkspaceTextFileWriteInput,
  type WorkspaceTextFileWriteResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostValidationErrorAggregate } from "../../effect/host-errors";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { MachineGitPort } from "../../ports/git-port";
import type { MachineSessionFoldersPort } from "../../ports/session-folders-port";
import { createSessionFolderTree } from "./session-folder-tree";
import { workspaceFileValidationError } from "./workspace-file-access";
import { prepareWorkspaceFileDownload } from "./workspace-file-download";
import { createWorkspaceTreeRefresh } from "./workspace-tree-refresh";
import {
  createWorkspaceTextFileService,
  type WorkspaceTextFileWriteError,
} from "./workspace-text-file-service";

/** A wrapper that checks some requests first can add its own failures as `Extra`. */
export type WorkspaceFilesService<Extra = never> = {
  dispose(): Effect.Effect<void>;
  refreshTree(
    input: WorkspaceFileTreeRefreshInput,
  ): Effect.Effect<WorkspaceFileTreeRefreshResult, HostValidationErrorAggregate | Extra>;
  readTextFile(
    input: WorkspaceTextFileReadInput,
  ): Effect.Effect<WorkspaceTextFileReadResult, HostValidationErrorAggregate | Extra>;
  prepareDownload(
    input: WorkspaceFileDownloadInput,
  ): Effect.Effect<WorkspaceFileDownload, HostValidationErrorAggregate | Extra>;
  writeTextFile(
    input: WorkspaceTextFileWriteInput,
  ): Effect.Effect<WorkspaceTextFileWriteResult, WorkspaceTextFileWriteError | Extra>;
};

export const createWorkspaceFilesService = (
  filesystem: FilesystemPort,
  gitPort: Pick<
    MachineGitPort,
    | "getFileTreeContext"
    | "listFileRegions"
    | "getCurrentBranch"
    | "getStatus"
    | "readCheckout"
    | "listChangedFiles"
    | "listFiles"
  >,
  sessionFolders: Pick<MachineSessionFoldersPort, "listEntries">,
): WorkspaceFilesService => {
  const textFiles = createWorkspaceTextFileService(filesystem, gitPort);
  const refreshCheckout = createWorkspaceTreeRefresh(filesystem, gitPort);
  const refreshFolder = createSessionFolderTree(sessionFolders);
  return {
    ...textFiles,
    dispose: () => refreshCheckout.dispose().pipe(Effect.andThen(refreshFolder.dispose())),
    refreshTree: (input) =>
      input.scope && isNoProjectWorkspace(input.scope.session.workspaceId)
        ? refreshFolder(input).pipe(
            Effect.mapError((cause) =>
              workspaceFileValidationError(
                cause,
                `Unable to refresh the files of the session: ${cause.message}`,
                { rootPath: input.rootPath },
              ),
            ),
          )
        : refreshCheckout(input),
    prepareDownload(input) {
      return prepareWorkspaceFileDownload(filesystem, gitPort, input);
    },
  };
};
