import { createReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { HostOperationError, toHostOperationError } from "../../effect/host-errors";
import {
  combineOutput,
  type GitCommandRunner,
  runGitAllowFailure,
  runGitWithStdinAllowFailure,
  runGit,
} from "./git-command-runner";
import { invalid, literal, RAW_DIFF_OPTIONS, STALE_SELECTION_MESSAGE } from "./git-local-changes";

export type ApplyMode = { cached: boolean; reverse: boolean };

type WritePatch = { text: string } | { path: string };

const applyPatch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  patch: WritePatch,
  mode: ApplyMode,
  check: boolean,
) => {
  // A user `apply.whitespace=fix` setting would rewrite the selected lines.
  const args = ["apply", "--whitespace=nowarn"];
  if (mode.cached) args.push("--cached");
  if (mode.reverse) args.push("--reverse");
  if (check) args.push("--check");
  if ("path" in patch)
    return runGitAllowFailure(runner, workingDirectory, [...args, "--", patch.path]);
  args.push("-");
  return runGitWithStdinAllowFailure(runner, workingDirectory, args, patch.text);
};

/** Checks the patch first, so a rejected patch changes nothing. */
export const checkAndApplyPatch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  patch: WritePatch,
  mode: ApplyMode,
  filePath: string,
) =>
  Effect.gen(function* () {
    const checked = yield* applyPatch(runner, workingDirectory, patch, mode, true);
    if (!checked.ok) {
      return yield* Effect.fail(
        invalid(
          `Git cannot apply the selected change to ${filePath}: ${combineOutput(checked.stdout, checked.stderr)} Refresh and review the changes.`,
          "selection",
        ),
      );
    }
    const applied = yield* applyPatch(runner, workingDirectory, patch, mode, false);
    if (!applied.ok) {
      return yield* Effect.fail(
        new HostOperationError({
          operation: "git.apply",
          message: `git apply failed for ${filePath}: ${combineOutput(applied.stdout, applied.stderr)}`,
        }),
      );
    }
  });

/**
 * Removes a staged edit from the index and the working file.
 * Both checks run first, so an overlap with unstaged edits changes nothing.
 */
export const discardStagedPatch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  patch: WritePatch,
  filePath: string,
) =>
  Effect.gen(function* () {
    const index = { cached: true, reverse: true };
    const worktree = { cached: false, reverse: true };
    const indexCheck = yield* applyPatch(runner, workingDirectory, patch, index, true);
    if (!indexCheck.ok) {
      return yield* Effect.fail(invalid(STALE_SELECTION_MESSAGE, "snapshots"));
    }
    const worktreeCheck = yield* applyPatch(runner, workingDirectory, patch, worktree, true);
    if (!worktreeCheck.ok) {
      return yield* Effect.fail(
        invalid(
          `The staged edit in ${filePath} overlaps unstaged edits, so it cannot be discarded alone. Unstage it, or review the unstaged edits first.`,
          "selection",
        ),
      );
    }
    const indexApplied = yield* applyPatch(runner, workingDirectory, patch, index, false);
    if (!indexApplied.ok) {
      return yield* Effect.fail(
        new HostOperationError({
          operation: "git.apply.cached",
          message: `git apply failed for ${filePath}: ${combineOutput(indexApplied.stdout, indexApplied.stderr)}`,
        }),
      );
    }
    const worktreeApplied = yield* applyPatch(runner, workingDirectory, patch, worktree, false);
    if (!worktreeApplied.ok) {
      return yield* Effect.fail(
        new HostOperationError({
          operation: "git.apply.worktree",
          message: `Git removed the staged edit in ${filePath} from the index, but could not update the working file: ${combineOutput(worktreeApplied.stdout, worktreeApplied.stderr)} Refresh to review the current state.`,
        }),
      );
    }
  });

/** Git writes the complete patch once. Both checks and both applications use that same file. */
export const discardStagedFile = (
  runner: GitCommandRunner,
  directory: string,
  paths: string[],
  file: string,
) =>
  Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () => mkdtemp(path.join(tmpdir(), "odt-discard-")),
      catch: (cause) => toHostOperationError(cause, "git.discard.temp"),
    }),
    (folder) =>
      Effect.gen(function* () {
        const patch = path.join(folder, "staged.patch");
        yield* runGit(runner, directory, [
          "diff",
          ...RAW_DIFF_OPTIONS,
          "--cached",
          "--binary",
          `--output=${patch}`,
          "--",
          ...paths.map(literal),
        ]);
        const size = yield* Effect.tryPromise({
          try: async () => {
            const decoder = new TextDecoder("utf8", { fatal: true });
            let bytes = 0;
            for await (const chunk of createReadStream(patch)) {
              decoder.decode(chunk, { stream: true });
              bytes += chunk.length;
            }
            decoder.decode();
            return bytes;
          },
          catch: (cause) =>
            cause instanceof TypeError
              ? invalid(
                  `${file} holds bytes that are not UTF-8 text. Unstage the file, then review and discard it in Unstaged.`,
                  "selection",
                )
              : toHostOperationError(cause, "git.discard.read"),
        });
        if (size === 0) return yield* Effect.fail(invalid(STALE_SELECTION_MESSAGE, "selection"));
        yield* discardStagedPatch(runner, directory, { path: patch }, file);
      }),
    (folder) => Effect.promise(() => rm(folder, { recursive: true, force: true })),
  );
