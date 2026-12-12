import type { SharedFileProblem } from "@openducktor/contracts";
import { Data, type Effect } from "effect";

export type RepositoryFileRead =
  | { readonly state: "missing" }
  | { readonly state: "file"; readonly text: string; readonly revision: string };

/** A shared file that the host cannot read or write. The path is relative to the checkout root. */
export class RepositoryFileError extends Data.TaggedError("RepositoryFileError")<{
  readonly path: string;
  readonly message: string;
  readonly nextAction: string;
  readonly cause?: unknown;
}> {}

/** The problem of a file that the host cannot read or write, as a review shows it. */
export const problemOfFileError = (error: RepositoryFileError): SharedFileProblem => ({
  path: error.path,
  message: error.message,
  nextAction: error.nextAction,
});

/** The file changed after the user reviewed it. */
export class RepositoryFileConflictError extends Data.TaggedError("RepositoryFileConflictError")<{
  readonly path: string;
}> {}

/**
 * The shared files of one opened checkout. Every path is relative to the checkout root, and a file
 * or folder that resolves outside the root fails before the host reads or changes it.
 */
export type CheckoutFiles = {
  /** The canonical checkout root that `openCheckout` resolved. */
  readonly root: string;
  readFile(relativePath: string): Effect.Effect<RepositoryFileRead, RepositoryFileError>;
  /** The relative paths of the files in a folder whose names end with the suffix, sorted. */
  listFiles(
    relativeDirectory: string,
    suffix: string,
  ): Effect.Effect<string[], RepositoryFileError>;
  /**
   * Replaces the file, or creates it when the expected revision is the absent revision. The write
   * is staged in the same folder, so a reader sees the old or the new content.
   */
  publishFile(input: {
    readonly relativePath: string;
    readonly expectedRevision: string;
    readonly text: string;
  }): Effect.Effect<
    { readonly revision: string },
    RepositoryFileError | RepositoryFileConflictError
  >;
  /** Deletes the file when it still has `expectedRevision`. A missing file is a conflict. */
  removeFile(input: {
    readonly relativePath: string;
    readonly expectedRevision: string;
  }): Effect.Effect<void, RepositoryFileError | RepositoryFileConflictError>;
};

/** The shared files of registered checkouts. */
export type RepositoryFilesPort = {
  /** Resolves the real path of the checkout root once. The files stay bound to that root. */
  openCheckout(repoPath: string): Effect.Effect<CheckoutFiles, RepositoryFileError>;
  /** The revision of a text, as `readFile` gives it. */
  revisionOf(text: string): string;
};

/** The shared files of the checkouts on the machine of the runner. */
export type MachineRepositoryFilesPort = RepositoryFilesPort & {
  /** The files under a root that `openCheckout` resolved before. */
  checkoutAt(root: string): CheckoutFiles;
};
