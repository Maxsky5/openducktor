import { Effect } from "effect";
import {
  type HostOperationErrorAggregate,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../effect/host-errors";
import { type GitCommandRunner, runGit } from "./git-command-runner";

export type GitObjectFormat = "sha1" | "sha256";

/** The hash that names the objects of the repository. */
export const readObjectFormat = (
  runner: GitCommandRunner,
  workingDirectory: string,
): Effect.Effect<GitObjectFormat, HostOperationErrorAggregate | HostValidationErrorAggregate> =>
  Effect.gen(function* () {
    const objectFormat = (yield* runGit(runner, workingDirectory, [
      "rev-parse",
      "--show-object-format",
    ])).trim();
    if (objectFormat === "sha1" || objectFormat === "sha256") {
      return objectFormat;
    }
    return yield* Effect.fail(
      new HostValidationError({
        message: `Unsupported git object format: ${objectFormat}`,
        field: "objectFormat",
      }),
    );
  });
