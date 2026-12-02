import type { Effect } from "effect";
import type { HostValidationError } from "../effect/host-errors";

type ReadLocalPreviewImageResult =
  | { kind: "ok"; bytes: Uint8Array; size: number }
  | { kind: "too_large"; size: number }
  | { kind: "blocked" }
  /** Neither the file nor the top-level entry of its path exists, as for a root-relative web URL. */
  | { kind: "not_local" }
  | { kind: "invalid" };

export type LocalPreviewImageReference = {
  filePath: string | undefined;
  extension: string;
  fragment: string;
};

/**
 * Reads local HTML preview files and referenced local image bytes outside the blocked config
 * directory. `workspaceRoots` are the repository and worktree directories that stay readable when
 * they are inside the blocked config directory.
 */
export type HtmlPreviewFilePort = {
  readHtmlFile(
    filePath: string,
    workspaceRoots: readonly string[],
  ): Effect.Effect<{ html: string; baseDir: string }, HostValidationError>;
  validateImageBaseDir(
    baseDir: string,
    workspaceRoots: readonly string[],
  ): Effect.Effect<void, HostValidationError>;
  resolveLocalImage(
    reference: string,
    relative: boolean,
    baseDir?: string,
  ): LocalPreviewImageReference | null;
  readLocalImage(
    filePath: string,
    workspaceRoots: readonly string[],
    maxBytes: number,
  ): Effect.Effect<ReadLocalPreviewImageResult>;
};
