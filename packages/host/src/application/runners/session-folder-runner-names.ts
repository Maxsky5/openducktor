import { Effect } from "effect";
import type { RunnerRegistryPort } from "../../ports/runner-registry-port";
import {
  dataFolderInRepositoryError,
  readDataFolderInRepository,
  type SessionFolderError,
  type SessionFoldersPort,
} from "../../ports/session-folders-port";
import { resolveRunnerLabel } from "../git/worktree-target-errors";

/** Adds the display name of the runner to the refusal of its data folder. */
export const withRunnerNames = (
  folders: SessionFoldersPort,
  runners: Pick<RunnerRegistryPort, "list">,
): SessionFoldersPort => {
  const nameRunner = <A>(work: Effect.Effect<A, SessionFolderError>) =>
    work.pipe(
      Effect.catch((cause) => {
        const refusal = readDataFolderInRepository(cause);
        return refusal === null
          ? Effect.fail(cause)
          : resolveRunnerLabel(runners).pipe(
              Effect.flatMap((name) =>
                Effect.fail(dataFolderInRepositoryError(refusal, `runner ${name}`, cause)),
              ),
            );
      }),
    );
  return {
    ...folders,
    create: (input) => nameRunner(folders.create(input)),
    recreate: (input) => nameRunner(folders.recreate(input)),
  };
};
