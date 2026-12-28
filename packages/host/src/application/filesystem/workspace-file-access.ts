import type {
  GitReadContext,
  WorkspaceFileScope,
  WorkspaceTextFileReadInput,
} from "@openducktor/contracts";
import { Data, Effect } from "effect";
import {
  findInCauseChain,
  type HostErrorDetails,
  HostValidationError,
  type HostValidationErrorAggregate,
  isPathNotFoundError,
} from "../../effect/host-errors";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { GitFileListOptions, MachineGitPort } from "../../ports/git-port";
import {
  isContainedPath,
  requireRelativePath,
  toWorkspaceRelativeCanonicalGitPath,
} from "./workspace-files-paths";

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

/** One file list request. A read context shares the checkout read with the rest of a refresh. */
type FileListRead = {
  relativePath?: string | undefined;
  options?: GitFileListOptions;
  readContext?: GitReadContext | undefined;
};

const requireWorkspaceCheckout = (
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
  });

export const loadWorkspaceFileEntries = (
  gitPort: Pick<MachineGitPort, "readCheckout" | "listFiles">,
  canonicalRoot: string,
  { relativePath, options, readContext }: FileListRead = {},
) =>
  Effect.gen(function* () {
    yield* requireWorkspaceCheckout(gitPort, canonicalRoot, readContext);
    return yield* gitPort.listFiles(canonicalRoot, relativePath, options).pipe(
      Effect.mapError((cause) =>
        workspaceFileValidationError(cause, `Unable to list Git files for '${canonicalRoot}'.`, {
          rootPath: canonicalRoot,
        }),
      ),
    );
  });

const loadWorkspaceFilePaths = (
  gitPort: Pick<MachineGitPort, "readCheckout" | "listFiles">,
  canonicalRoot: string,
  read: FileListRead = {},
) =>
  loadWorkspaceFileEntries(gitPort, canonicalRoot, read).pipe(
    Effect.map((entries) => entries.map((entry) => entry.path)),
  );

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

/** A read failure of a file request, with the field and details of the access failure. */
const mapReadAccessFailure = (cause: WorkspaceFileAccessError): HostValidationErrorAggregate =>
  new HostValidationError({
    message: findInCauseChain(cause, isPathNotFoundError)
      ? `The file no longer exists: ${cause.details.relativePath}`
      : cause.message,
    field: cause.field,
    details: cause.details,
    cause,
  });

/** Previews and downloads read a specific file, including files that Git ignores. */
export const resolveReadableWorkspaceFile = (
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
    ).pipe(Effect.mapError(mapReadAccessFailure));
    return { canonicalRoot, relativePath, canonicalPath };
  });

/** Saves require Git to list both paths unless the user selected a local file. */
export const resolveWritableWorkspaceFile = (
  filesystem: FilesystemPort,
  gitPort: Pick<MachineGitPort, "readCheckout" | "listFiles">,
  canonicalRoot: string,
  relativePath: string,
  scope: WorkspaceFileScope | undefined,
) =>
  Effect.gen(function* () {
    if (scope?.kind === "local")
      return yield* canonicalizeContainedWorkspaceFile(filesystem, canonicalRoot, relativePath);
    const listedFilePaths = yield* loadWorkspaceFilePaths(gitPort, canonicalRoot, { relativePath });
    if (!listedFilePaths.includes(relativePath)) {
      return yield* new WorkspaceFileAccessError({
        code: "unavailable_file",
        field: "relativePath",
        message: `File '${relativePath}' is not available in the workspace file tree.`,
        details: { rootPath: canonicalRoot, relativePath },
      });
    }
    const canonicalPath = yield* canonicalizeContainedWorkspaceFile(
      filesystem,
      canonicalRoot,
      relativePath,
    );
    const canonicalRelativePath = toWorkspaceRelativeCanonicalGitPath(
      filesystem,
      canonicalRoot,
      canonicalPath,
    );
    const requestedPath = filesystem.join(canonicalRoot, relativePath);
    if (filesystem.relative(requestedPath, canonicalPath) === "") {
      return canonicalPath;
    }
    const targetPaths = yield* loadWorkspaceFilePaths(gitPort, canonicalRoot, {
      relativePath: canonicalRelativePath,
      options: { caseInsensitive: true },
    });
    const hasCanonicalTarget = targetPaths.some(
      (targetPath) =>
        filesystem.relative(filesystem.join(canonicalRoot, targetPath), canonicalPath) === "",
    );
    if (!hasCanonicalTarget) {
      return yield* new WorkspaceFileAccessError({
        code: "unavailable_file",
        field: "relativePath",
        message: `File '${relativePath}' target is not available in the workspace file tree.`,
        details: { rootPath: canonicalRoot, relativePath },
      });
    }
    return canonicalPath;
  });
