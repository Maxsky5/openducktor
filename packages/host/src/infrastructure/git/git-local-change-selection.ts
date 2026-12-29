import path from "node:path";
import type { GitFileDiff, GitChangeGroup, GitChangeSelectionResult } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type {
  GitChangeInput,
  GitLocalChangeGroupData,
  GitLocalChangesData,
  GitPortError,
} from "../../ports/git-port";
import {
  type ApplyMode,
  discardStagedFile,
  discardStagedPatch,
  checkAndApplyPatch,
} from "./git-apply-patch";
import { patchHash } from "./git-patch-stream";
import {
  combineOutput,
  GIT_OUTPUT_ENCODING_FIELD,
  type GitCommandRunner,
  pathExists,
  runGitAllowFailure,
  runGitStrictUtf8,
} from "./git-command-runner";
import { invalid, literal, RAW_DIFF_OPTIONS, STALE_SELECTION_MESSAGE } from "./git-local-changes";
import { combinePatchHunk, hunksMatch, parsePatchHunks } from "./git-patch";

const runGitStep = (
  runner: GitCommandRunner,
  workingDirectory: string,
  args: string[],
  operation: string,
) =>
  Effect.gen(function* () {
    const result = yield* runGitAllowFailure(runner, workingDirectory, args);
    if (!result.ok) {
      return yield* Effect.fail(
        new HostOperationError({
          operation,
          message: `git ${args[0]} failed: ${combineOutput(result.stdout, result.stderr)}`,
        }),
      );
    }
  });

/**
 * The reason that a file has no independent chunk actions, or null when it has them.
 * The panel shows the same rules in `git-file-row-actions.ts`.
 */
const chunkActionUnavailableReason = (fileDiff: GitFileDiff): string | null => {
  if (fileDiff.type === "submodule") return "Submodule changes have no text chunks.";
  if (fileDiff.type === "added") return "New files change only as a whole file.";
  if (fileDiff.type === "deleted") return "Deleted files change only as a whole file.";
  if (fileDiff.type === "renamed") return "Renamed files change only as a whole file.";
  if (/^(?:old|new) mode 120000$/mu.test(fileDiff.diff)) {
    return "A symbolic link changes only as a whole file.";
  }
  return null;
};

/**
 * Reads the patch that a write applies. Display diffs lose carriage returns, and the runner reads
 * UTF-8 text, so a write reads its own patch and refuses bytes that the text round trip changes.
 */
const readWritePatch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  group: GitChangeGroup,
  paths: string[],
) =>
  Effect.gen(function* () {
    const args = ["diff", ...RAW_DIFF_OPTIONS];
    if (group === "staged") args.push("--cached");

    // The patch goes back to Git as text, so bytes that are not UTF-8 would change on the way.
    const patch = yield* runGitStrictUtf8(runner, workingDirectory, [
      ...args,
      "--",
      ...paths.map(literal),
    ]).pipe(
      Effect.catchIf(
        (error) =>
          error instanceof HostValidationError && error.field === GIT_OUTPUT_ENCODING_FIELD,
        () =>
          Effect.fail(
            invalid(
              `${paths[0]} holds bytes that are not UTF-8 text, so Git cannot change this selection without changing those bytes. Use the file action.`,
              "selection",
            ),
          ),
      ),
    );
    if (!patch.trim()) return yield* Effect.fail(invalid(STALE_SELECTION_MESSAGE, "selection"));
    return patch;
  });

const parseHunks = (patch: string) =>
  Effect.try({
    try: () => parsePatchHunks(patch),
    catch: (cause) =>
      cause instanceof HostValidationError
        ? cause
        : invalid(cause instanceof Error ? cause.message : String(cause), "selection"),
  });

const selectHunkPatch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  groupName: GitChangeGroup,
  group: GitLocalChangeGroupData,
  filePath: string,
  hunkIndex: number,
) =>
  Effect.gen(function* () {
    const fileDiff = group.fileDiffs.find((diff) => diff.file === filePath);
    if (!fileDiff) return yield* Effect.fail(invalid(STALE_SELECTION_MESSAGE, "selection"));
    const unavailable = chunkActionUnavailableReason(fileDiff);
    if (unavailable) {
      return yield* Effect.fail(invalid(`${unavailable} Use the file action.`, "selection"));
    }
    const raw = yield* readWritePatch(runner, workingDirectory, groupName, [filePath]);
    const parsed = yield* parseHunks(raw);
    // The snapshot check proved the reviewed diff. A file can change after that check, so the
    // patch to apply must hold the same chunks, with the same ranges and the same lines.
    if (fileDiff.deferredPatch) {
      if (patchHash(raw) !== fileDiff.deferredPatch.hash)
        return yield* Effect.fail(invalid(STALE_SELECTION_MESSAGE, "selection"));
    } else {
      const reviewed = yield* parseHunks(fileDiff.diff);
      if (
        reviewed.hunks.length !== parsed.hunks.length ||
        reviewed.hunks.some((hunk, index) => {
          const applied = parsed.hunks[index];
          return !applied || !hunksMatch(hunk, applied);
        })
      ) {
        return yield* Effect.fail(invalid(STALE_SELECTION_MESSAGE, "selection"));
      }
    }
    if (parsed.renamePaths) {
      return yield* Effect.fail(
        invalid("Renamed files change only as a whole file. Use the file action.", "selection"),
      );
    }
    const hunk = parsed.hunks[hunkIndex];
    if (!hunk) {
      return yield* Effect.fail(
        invalid(
          parsed.hunks.length === 0
            ? "This change has no text chunks. Use the file action."
            : STALE_SELECTION_MESSAGE,
          "selection",
        ),
      );
    }
    return combinePatchHunk(parsed.header, hunk);
  });

/** Edits inside a submodule that stays on its recorded commit. Git shows them with `-dirty`. */
const SUBMODULE_EDITS_ONLY = /^-Subproject commit ([0-9a-f]+)\n\+Subproject commit \1-dirty$/mu;

const submoduleDiff = (group: GitLocalChangeGroupData, filePath: string) =>
  group.fileDiffs.find((diff) => diff.file === filePath && diff.type === "submodule");

/**
 * Git applies a submodule change to the index only, and a plain restore does not change the
 * submodule checkout or the files inside it. Discard would report a change that did not happen,
 * so it stops first.
 */
const requireDiscardable = (group: GitLocalChangeGroupData, filePath: string) => {
  const diff = submoduleDiff(group, filePath);
  if (!diff) return Effect.void;
  return Effect.fail(
    invalid(
      SUBMODULE_EDITS_ONLY.test(diff.diff)
        ? `${filePath} has edits inside the submodule. Discard them inside the submodule, for example with \`git -C ${filePath} restore .\`.`
        : `${filePath} is a submodule. Discard cannot change the commit that the submodule has checked out. Run \`git submodule update -- ${filePath}\` to check out the recorded commit, or unstage the change.`,
      "selection",
    ),
  );
};

/** The parent repository records only the commit of a submodule, so edits inside it cannot stage. */
const requireStageable = (group: GitLocalChangeGroupData, filePath: string) =>
  SUBMODULE_EDITS_ONLY.test(submoduleDiff(group, filePath)?.diff ?? "")
    ? Effect.fail(
        invalid(
          `${filePath} has edits only inside the submodule. Commit them in the submodule, then stage its new commit.`,
          "selection",
        ),
      )
    : Effect.void;

const requireGroupEntry = (group: GitLocalChangeGroupData, filePath: string) =>
  Effect.gen(function* () {
    const status = group.fileStatuses.find((entry) => entry.path === filePath);
    const diff = group.fileDiffs.find((entry) => entry.file === filePath);
    if (!status && !diff) {
      return yield* Effect.fail(invalid(STALE_SELECTION_MESSAGE, "selection"));
    }
    return status;
  });

/** A rename removes its source path, so a file action changes both paths. A copy keeps its source. */
const renamePaths = (group: GitLocalChangeGroupData, filePath: string): string[] => {
  const status = group.fileStatuses.find((entry) => entry.path === filePath);
  return status?.status === "renamed" && status.originalPath
    ? [filePath, status.originalPath]
    : [filePath];
};

const discardUntrackedFile = (runner: GitCommandRunner, workingDirectory: string, file: string) =>
  Effect.gen(function* () {
    yield* runGitStep(
      runner,
      workingDirectory,
      ["clean", "-f", "-q", "--", literal(file)],
      "git.clean",
    );
    // Git skips a nested repository without reporting an error.
    if (yield* pathExists(path.join(workingDirectory, file))) {
      return yield* Effect.fail(
        new HostOperationError({
          operation: "git.clean",
          message: `Git did not delete ${file}. Delete it outside OpenDucktor, then refresh.`,
        }),
      );
    }
  });

const changeFile = (
  runner: GitCommandRunner,
  workingDirectory: string,
  changes: GitLocalChangesData,
  input: GitChangeInput & { selection: { kind: "file"; filePath: string } },
): Effect.Effect<string[], GitPortError> =>
  Effect.gen(function* () {
    const filePath = input.selection.filePath;
    const group = changes[input.group];
    const status = yield* requireGroupEntry(group, filePath);
    if (input.action === "stage") {
      yield* requireStageable(group, filePath);
      const paths = renamePaths(group, filePath);
      yield* runGitStep(
        runner,
        workingDirectory,
        ["add", "-A", "--", ...paths.map(literal)],
        "git.add",
      );
      return paths;
    }
    if (input.action === "unstage") {
      const paths = renamePaths(group, filePath);
      yield* runGitStep(
        runner,
        workingDirectory,
        ["reset", "-q", "--", ...paths.map(literal)],
        "git.reset",
      );
      return paths;
    }
    yield* requireDiscardable(group, filePath);
    if (input.group === "unstaged") {
      if (status?.status === "untracked") {
        yield* discardUntrackedFile(runner, workingDirectory, filePath);
      } else if (status?.status === "added" || status?.status === "renamed") {
        // Only an intent-to-add entry is added or renamed in the working tree. A restore keeps its
        // empty index entry, so the entry and the file go, and a rename source comes back.
        yield* runGitStep(
          runner,
          workingDirectory,
          ["rm", "-f", "-q", "--", literal(filePath)],
          "git.rm",
        );
        if (status.originalPath) {
          yield* runGitStep(
            runner,
            workingDirectory,
            ["restore", "--worktree", "--", literal(status.originalPath)],
            "git.restore",
          );
        }
        return renamePaths(group, filePath);
      } else {
        yield* runGitStep(
          runner,
          workingDirectory,
          ["restore", "--worktree", "--", literal(filePath)],
          "git.restore",
        );
      }
      return [filePath];
    }
    const paths = renamePaths(group, filePath);
    yield* discardStagedFile(runner, workingDirectory, paths, filePath);
    return paths;
  });

const changeHunk = (
  runner: GitCommandRunner,
  workingDirectory: string,
  changes: GitLocalChangesData,
  input: GitChangeInput & { selection: { kind: "hunk"; filePath: string; hunkIndex: number } },
): Effect.Effect<string[], GitPortError> =>
  Effect.gen(function* () {
    const { filePath, hunkIndex } = input.selection;
    const patch = yield* selectHunkPatch(
      runner,
      workingDirectory,
      input.group,
      changes[input.group],
      filePath,
      hunkIndex,
    );
    if (input.action === "discard" && input.group === "staged") {
      yield* discardStagedPatch(runner, workingDirectory, { text: patch }, filePath);
      return [filePath];
    }
    const mode = {
      stage: { cached: true, reverse: false },
      unstage: { cached: true, reverse: true },
      discard: { cached: false, reverse: true },
    } satisfies Record<GitChangeInput["action"], ApplyMode>;
    yield* checkAndApplyPatch(
      runner,
      workingDirectory,
      { text: patch },
      mode[input.action],
      filePath,
    );
    return [filePath];
  });

const changeAll = (
  runner: GitCommandRunner,
  workingDirectory: string,
  changes: GitLocalChangesData,
  input: GitChangeInput,
): Effect.Effect<string[], GitPortError> =>
  Effect.gen(function* () {
    if (changes.conflicted.fileStatuses.length > 0) {
      return yield* Effect.fail(
        invalid("Resolve the conflicted files before you change the whole group.", "selection"),
      );
    }
    const group = changes[input.group];
    const paths = group.fileStatuses.flatMap((status) =>
      status.originalPath ? [status.path, status.originalPath] : [status.path],
    );
    if (paths.length === 0) {
      return yield* Effect.fail(invalid(`There are no ${input.group} changes.`, "selection"));
    }
    if (input.action === "stage") {
      // Git would skip these edits, so Stage all would change only part of the group.
      for (const diff of group.fileDiffs) yield* requireStageable(group, diff.file);
    }
    const args =
      input.action === "stage" ? ["add", "-A", "--", ":(top)"] : ["reset", "-q", "--", ":(top)"];
    yield* runGitStep(runner, workingDirectory, args, `git.${args[0]}`);
    return paths;
  });

export const changeLocalSelection = (
  runner: GitCommandRunner,
  workingDirectory: string,
  changes: GitLocalChangesData,
  input: GitChangeInput,
): Effect.Effect<Pick<GitChangeSelectionResult, "affectedPaths">, GitPortError> =>
  Effect.gen(function* () {
    const { selection } = input;
    let affectedPaths: string[];
    if (selection.kind === "all") {
      affectedPaths = yield* changeAll(runner, workingDirectory, changes, input);
    } else if (selection.kind === "file") {
      affectedPaths = yield* changeFile(runner, workingDirectory, changes, { ...input, selection });
    } else {
      affectedPaths = yield* changeHunk(runner, workingDirectory, changes, { ...input, selection });
    }
    return { affectedPaths };
  });
