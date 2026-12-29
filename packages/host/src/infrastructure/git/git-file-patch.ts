import { streamGit } from "./git-stream";
import type { GitFilePatchRequest } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { type GitCommandRunner, runGit } from "./git-command-runner";
import { resolveBranchDiffBase } from "./git-diff";
import { DIFF_PREFIX_OPTIONS } from "./git-diff-header";
import { invalid, literal, RAW_DIFF_OPTIONS } from "./git-local-changes";
import { createPatchReader, displayPatch } from "./git-patch-stream";
import { loadNoIndexDiffPayload } from "./git-untracked-diff";

export const readFilePatch = (
  runner: GitCommandRunner,
  directory: string,
  input: GitFilePatchRequest,
) =>
  Effect.gen(function* () {
    const { scope, file, originalPath, targetBranch } = input;
    const local = scope !== "target" && scope !== "uncommitted";
    if (input.untracked) {
      // --no-index accepts filesystem paths. Only pass it a name listed by Git in this checkout.
      const listed = yield* runGit(runner, directory, [
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        literal(file),
      ]);
      if (listed !== file + "\0") return displayPatch(createPatchReader(true).finish());
      const { patch } = yield* loadNoIndexDiffPayload(runner, directory, file, local, true);
      return displayPatch(patch);
    }
    const args = ["diff", ...(local ? RAW_DIFF_OPTIONS : DIFF_PREFIX_OPTIONS)];
    if (scope === "staged") args.push("--cached");
    if (scope === "conflicted") args.push("--no-renames", "HEAD");
    if (scope === "uncommitted") args.push("--end-of-options", targetBranch ?? "HEAD");
    if (scope === "target") {
      if (!targetBranch)
        return yield* Effect.fail(
          invalid("Select the target branch, then refresh changes.", "targetBranch"),
        );
      const base = yield* resolveBranchDiffBase(runner, directory, targetBranch);
      args.push("--end-of-options", base);
    }
    args.push("--", literal(file));
    if (originalPath) args.push(literal(originalPath));
    const reader = createPatchReader(true);
    const result = yield* streamGit(runner, directory, args, reader.write);
    if (!result.ok)
      return yield* Effect.fail(
        new HostOperationError({
          operation: "git.diff",
          message: `Could not read the patch for ${file}: ${result.stderr.trim()}. Refresh the changes.`,
        }),
      );
    return displayPatch(reader.finish());
  });
