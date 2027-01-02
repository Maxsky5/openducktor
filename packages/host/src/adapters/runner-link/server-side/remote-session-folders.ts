import { RUNNER_SESSION_FOLDERS_CAPABILITY } from "@openducktor/contracts";
import { Effect } from "effect";
import type { RunnerPort } from "../../../ports/runner-port";
import {
  SESSION_FOLDER_ERRORS,
  type SessionFolderError,
  type SessionFoldersPort,
} from "../../../ports/session-folders-port";
import { runnerCaller } from "../link-caller";

/** The session folders of the selected runner. Each method is one runner operation. */
export const createRemoteSessionFolders = (
  runner: RunnerPort,
  capabilities: Effect.Effect<ReadonlySet<string>, SessionFolderError>,
): SessionFoldersPort => {
  const call = runnerCaller(runner, SESSION_FOLDER_ERRORS);
  return {
    create: (input) =>
      call("sessionFolders.create", input).pipe(
        Effect.map(({ workingDirectory }) => workingDirectory),
      ),
    recreate: (input) =>
      call("sessionFolders.recreate", input).pipe(
        Effect.map(({ workingDirectory }) => workingDirectory),
      ),
    // An older runner has no session folders, so no directory is in them.
    findInside: (input) =>
      Effect.gen(function* () {
        const { length } = input.directories;
        if (length === 0 || !(yield* capabilities).has(RUNNER_SESSION_FOLDERS_CAPABILITY))
          return [];
        return (yield* call("sessionFolders.findInside", {
          directories: [...input.directories],
        })).inside;
      }),
    discardEmpty: (input) => call("sessionFolders.discardEmpty", input),
    remove: (input) => call("sessionFolders.remove", input).pipe(Effect.asVoid),
  };
};
