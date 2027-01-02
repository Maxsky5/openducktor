import type { SESSION_FOLDER_OPERATIONS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { SessionFoldersPort } from "../../../ports/session-folders-port";
import type { OperationHandlers } from "../runner-link-operations";

/** Runs the session folder operations of the server with the data folder of the runner. */
export const createSessionFolderOperationHandlers = (
  folders: SessionFoldersPort,
): OperationHandlers<typeof SESSION_FOLDER_OPERATIONS> => ({
  "sessionFolders.create": (input) =>
    folders.create(input).pipe(Effect.map((workingDirectory) => ({ workingDirectory }))),
  "sessionFolders.recreate": (input) =>
    folders.recreate(input).pipe(Effect.map((workingDirectory) => ({ workingDirectory }))),
  "sessionFolders.findInside": (input) =>
    folders.findInside(input).pipe(Effect.map((inside) => ({ inside }))),
  "sessionFolders.discardEmpty": (input) => folders.discardEmpty(input),
  "sessionFolders.remove": (input) => folders.remove(input).pipe(Effect.as(null)),
});
