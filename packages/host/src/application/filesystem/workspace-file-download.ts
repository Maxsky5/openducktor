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
  resolveReadableWorkspaceFile,
  workspaceFileValidationError,
} from "./workspace-file-access";

/**
 * A download reads only metadata and has no size limit. The stream checks the revision
 * before it sends a byte.
 */
export const prepareWorkspaceFileDownload = (
  filesystem: FilesystemPort,
  gitPort: Pick<MachineGitPort, "readCheckout">,
  input: WorkspaceFileDownloadInput,
): Effect.Effect<WorkspaceFileDownload, HostValidationErrorAggregate> =>
  Effect.gen(function* () {
    const { canonicalRoot, relativePath, canonicalPath } = yield* resolveReadableWorkspaceFile(
      filesystem,
      gitPort,
      input,
    );
    const details = { rootPath: canonicalRoot, relativePath };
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
