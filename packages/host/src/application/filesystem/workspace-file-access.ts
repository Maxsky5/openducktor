import type { GitReadContext, WorkspaceTextFileReadInput } from "@openducktor/contracts";
import { Data, Effect } from "effect";
import {
  findInCauseChain,
  type HostErrorDetails,
  HostValidationError,
  isPathNotFoundError,
} from "../../effect/host-errors";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { MachineGitPort } from "../../ports/git-port";
import { isContainedPath, requireRelativePath } from "./workspace-files-paths";

export const workspaceFileValidationError = <Details extends object>(
  cause: unknown,
  message: string,
  details?: HostErrorDetails<Details>,
): HostValidationError<Details> =>
  details
    ? new HostValidationError({ message, cause, details })
    : new HostValidationError({ message, cause });

export class WorkspaceFileAccessError extends Data.TaggedError("WorkspaceFileAccessError")<{
  readonly code: "path_escape" | "unavailable_file";
  readonly message: string;
  readonly field: "relativePath";
  readonly details: { rootPath: string; relativePath: string };
  readonly cause?: unknown;
}> {}

export const canonicalizeWorkspaceRoot = (filesystem: FilesystemPort, rootPath: string) =>
  Effect.gen(function* () {
    const canonicalRoot = yield* filesystem.canonicalize(rootPath).pipe(
      Effect.mapError((cause) =>
        workspaceFileValidationError(cause, `Unable to resolve workspace root '${rootPath}'.`, {
          rootPath,
        }),
      ),
    );
    const metadata = yield* filesystem
      .stat(canonicalRoot)
      .pipe(
        Effect.mapError((cause) =>
          workspaceFileValidationError(
            cause,
            `Unable to inspect workspace root '${canonicalRoot}'.`,
            { rootPath: canonicalRoot },
          ),
        ),
      );
    if (!metadata.isDirectory) {
      return yield* Effect.fail(
        new HostValidationError({
          field: "rootPath",
          message: `Workspace root is not a directory: ${canonicalRoot}`,
          details: { rootPath: canonicalRoot },
        }),
      );
    }
    return canonicalRoot;
  });

export const requireWorkspaceCheckout = (
  gitPort: Pick<MachineGitPort, "readCheckout">,
  canonicalRoot: string,
  readContext?: GitReadContext,
) =>
  Effect.gen(function* () {
    const checkout = yield* gitPort
      .readCheckout(canonicalRoot, readContext)
      .pipe(
        Effect.mapError((cause) =>
          workspaceFileValidationError(
            cause,
            `Unable to inspect Git repository '${canonicalRoot}'.`,
            { rootPath: canonicalRoot },
          ),
        ),
      );
    if (!checkout) {
      return yield* Effect.fail(
        new HostValidationError({
          field: "rootPath",
          message: `Select a folder in a Git checkout. This folder is outside a checkout: ${canonicalRoot}`,
          details: { rootPath: canonicalRoot },
        }),
      );
    }
    return checkout.root;
  });

const canonicalizeContainedWorkspaceFile = (
  filesystem: FilesystemPort,
  canonicalRoot: string,
  relativePath: string,
) =>
  Effect.gen(function* () {
    const requestedPath = filesystem.join(canonicalRoot, relativePath);
    const outsideRoot = () =>
      new WorkspaceFileAccessError({
        code: "path_escape",
        field: "relativePath",
        message: `File '${relativePath}' is outside the selected workspace root.`,
        details: { rootPath: canonicalRoot, relativePath },
      });
    if (!isContainedPath(filesystem, canonicalRoot, requestedPath)) return yield* outsideRoot();
    const canonicalPath = yield* filesystem.canonicalize(requestedPath).pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceFileAccessError({
            code: "unavailable_file",
            field: "relativePath",
            message: `Unable to resolve file '${relativePath}'.`,
            details: { rootPath: canonicalRoot, relativePath },
            cause,
          }),
      ),
    );
    if (!isContainedPath(filesystem, canonicalRoot, canonicalPath)) return yield* outsideRoot();
    return canonicalPath;
  });

/** Previews, downloads and saves resolve the path on disk, including files that Git ignores. */
export const resolveWorkspaceFile = (
  filesystem: FilesystemPort,
  gitPort: Pick<MachineGitPort, "readCheckout">,
  input: Pick<WorkspaceTextFileReadInput, "rootPath" | "relativePath" | "scope" | "readContext">,
) =>
  Effect.gen(function* () {
    const canonicalRoot = yield* canonicalizeWorkspaceRoot(filesystem, input.rootPath);
    const relativePath = yield* requireRelativePath(input.relativePath);
    // The chat guard already verified its checkout. Local files can be outside any checkout.
    if (!input.scope) yield* requireWorkspaceCheckout(gitPort, canonicalRoot, input.readContext);
    const canonicalPath = yield* canonicalizeContainedWorkspaceFile(
      filesystem,
      canonicalRoot,
      relativePath,
    );
    return { canonicalRoot, relativePath, canonicalPath };
  });

/** Reads report validation errors. Saves use the specific access failure code. */
export const resolveReadableWorkspaceFile = (...args: Parameters<typeof resolveWorkspaceFile>) =>
  resolveWorkspaceFile(...args).pipe(
    Effect.catchTag("WorkspaceFileAccessError", (cause) =>
      Effect.fail(
        new HostValidationError({
          message: findInCauseChain(cause, isPathNotFoundError)
            ? `The file no longer exists: ${cause.details.relativePath}`
            : cause.message,
          field: cause.field,
          details: cause.details,
          cause,
        }),
      ),
    ),
  );
