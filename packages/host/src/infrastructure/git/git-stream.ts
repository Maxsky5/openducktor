import { Effect } from "effect";
import type { GitCommandRunner } from "./git-command-runner";

export const runGitRecords = (
  runner: GitCommandRunner,
  directory: string,
  args: string[],
  strictUtf8 = false,
) =>
  runner(directory, args, { records: true, strictUtf8 }).pipe(
    Effect.map((result) => result.stdout),
  );

/** A runner can deliver chunks and return any remaining bytes as stdout. */
export const streamGit = (
  runner: GitCommandRunner,
  directory: string,
  args: string[],
  onStdout: (chunk: Buffer) => void,
) =>
  Effect.gen(function* () {
    const result = yield* runner(directory, args, { allowFailure: true, onStdout });
    if (result.stdout) onStdout(Buffer.from(result.stdout));
    return result;
  });
