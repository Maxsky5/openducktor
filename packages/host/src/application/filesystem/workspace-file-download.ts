import {
  type WorkspaceFileDownload,
  type WorkspaceFileDownloadInput,
  workspaceFileDownloadSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError, type HostValidationErrorAggregate } from "../../effect/host-errors";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { MachineGitPort } from "../../ports/git-port";
import {
  canonicalizeWorkspaceRoot,
  mapReadAccessFailure,
  resolveAvailableWorkspaceFile,
  workspaceFileValidationError,
} from "./workspace-file-access";
import { isContainedPath, requireRelativePath } from "./workspace-files-paths";

/**
 * Checks access to a file for a download with the rules of a text read for its scope. It reads no
 * contents and has no size limit. The stream checks the revision before it sends a byte.
 */
export const prepareWorkspaceFileDownload = (
  filesystem: FilesystemPort,
  gitPort: Pick<MachineGitPort, "readCheckout" | "listFiles">,
  input: WorkspaceFileDownloadInput,
): Effect.Effect<WorkspaceFileDownload, HostValidationErrorAggregate> =>
  Effect.gen(function* () {
    const canonicalRoot = yield* canonicalizeWorkspaceRoot(filesystem, input.rootPath);
    const relativePath = yield* requireRelativePath(input.relativePath);
    const details = { rootPath: canonicalRoot, relativePath };
    const requestedPath = filesystem.join(canonicalRoot, relativePath);
    // A path that leaves the root is never probed, so a download reveals nothing outside it.
    if (!isContainedPath(filesystem, canonicalRoot, requestedPath))
      return yield* new HostValidationError({
        field: "relativePath",
        message: `File '${relativePath}' is outside the selected workspace root.`,
        details,
      });
    const exists = yield* filesystem
      .exists(requestedPath)
      .pipe(
        Effect.mapError((cause) =>
          workspaceFileValidationError(cause, `Cannot inspect '${relativePath}'.`, details),
        ),
      );
    if (!exists)
      return yield* new HostValidationError({
        field: "relativePath",
        message: `The file no longer exists: ${relativePath}`,
        details,
      });
    const canonicalPath = yield* resolveAvailableWorkspaceFile(
      filesystem,
      gitPort,
      canonicalRoot,
      relativePath,
      input.scope,
    ).pipe(
      Effect.mapError((cause) =>
        cause._tag === "WorkspaceFileAccessError" ? mapReadAccessFailure(cause) : cause,
      ),
    );
    const metadata = yield* filesystem
      .stat(canonicalPath, { mediaRevision: true })
      .pipe(
        Effect.mapError((cause) =>
          workspaceFileValidationError(cause, `Cannot inspect '${relativePath}'.`, details),
        ),
      );
    if (!metadata.isFile || !metadata.mediaRevision)
      return yield* new HostValidationError({
        field: "relativePath",
        message: `Selected path is not a file: ${relativePath}`,
        details,
      });
    return workspaceFileDownloadSchema.parse({
      rootPath: canonicalRoot,
      relativePath,
      revision: metadata.mediaRevision,
      size: metadata.size,
    });
  });
