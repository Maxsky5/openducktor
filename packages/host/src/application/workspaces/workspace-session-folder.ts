import {
  NO_PROJECT_WORKSPACE_ID,
  type WorkspaceSession,
  type WorkspaceSessionArchivePreview,
  type WorkspaceSessionFolderTarget,
} from "@openducktor/contracts";
import { Cause, Effect, Exit } from "effect";
import {
  causeMessage,
  type HostError,
  HostOperationError,
  HostValidationError,
} from "../../effect/host-errors";
import type { SessionFoldersPort } from "../../ports/session-folders-port";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import { chatOwner, outsideChatFamily } from "./workspace-session-worktree-owners";

/**
 * Runs the start of a session in its folder. When the start fails, it removes the folder if it is
 * empty. Otherwise the error shows the path of the folder that stays. `setKept(true)` tells that the
 * runtime has a session in the folder, so a later failure keeps it.
 */
export const withStartFolder = <A, E extends Error>(
  folders: Pick<SessionFoldersPort, "discardEmpty">,
  acquire: Effect.Effect<string, HostError>,
  use: (workingDirectory: string, setKept: (kept: boolean) => void) => Effect.Effect<A, E>,
): Effect.Effect<A, E | HostError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const workingDirectory = yield* acquire;
      let keep = false;
      const result = yield* Effect.exit(
        restore(
          use(workingDirectory, (kept) => {
            keep = kept;
          }),
        ),
      );
      if (Exit.isSuccess(result)) return result.value;
      if (keep) return yield* Effect.failCause(result.cause);
      const discarded = yield* Effect.result(folders.discardEmpty({ workingDirectory }));
      if (discarded._tag === "Success" && discarded.success.removed)
        return yield* Effect.failCause(result.cause);
      if (Cause.hasInterruptsOnly(result.cause)) return yield* Effect.failCause(result.cause);
      const note =
        discarded._tag === "Success"
          ? `The session folder has files, so it stays: ${workingDirectory}.`
          : `OpenDucktor could not remove the session folder ${workingDirectory}: ${discarded.failure.message}`;
      return yield* new HostOperationError({
        operation: "workspaceSession.start.folder",
        message: `${causeMessage(result.cause)} ${note}`,
        cause: Cause.squash(result.cause),
      });
    }),
  );

type SessionFolderUsers = {
  /** The sessions that are not archived. They protect the folder. */
  active: WorkspaceSessionArchivePreview["sharedWith"];
  /** The archived sessions, which lose their files with the folder. */
  archived: WorkspaceSessionArchivePreview["sharedWith"];
};

/**
 * The other sessions that use the folder of a session on its runner. The side chats and the
 * subagents of the session do not count, because they are archived or moved with it. A moved
 * session no longer uses the folder, so its `family` is already gone from the read.
 */
export const readSessionFolderUsers = (
  store: Pick<WorkspaceSessionStorePort, "listForWorktreeOwnership">,
  folder: { runnerId: string; workingDirectory: string; sessionId: string },
): Effect.Effect<SessionFolderUsers, TaskStoreError> =>
  store
    .listForWorktreeOwnership({
      runnerId: folder.runnerId,
      workspaces: [{ workspaceId: NO_PROJECT_WORKSPACE_ID }],
    })
    .pipe(
      Effect.map((chats) => {
        const users = outsideChatFamily(chats, NO_PROJECT_WORKSPACE_ID, folder.sessionId).filter(
          (chat) => chat.workingDirectory === folder.workingDirectory,
        );
        return {
          active: users.filter((chat) => chat.archivedAt === null).map(chatOwner),
          archived: users.filter((chat) => chat.archivedAt !== null).map(chatOwner),
        };
      }),
    );

/** Stops the deletion of a folder that another active session uses. */
export const requireUnsharedSessionFolder = (
  store: Pick<WorkspaceSessionStorePort, "listForWorktreeOwnership">,
  session: WorkspaceSession,
) =>
  readSessionFolderUsers(store, {
    runnerId: session.runnerId,
    workingDirectory: session.executionTarget.workingDirectory,
    sessionId: session.id,
  }).pipe(
    Effect.flatMap(({ active }) =>
      active.length === 0
        ? Effect.void
        : Effect.fail(
            new HostValidationError({
              field: "removeSessionFolder",
              message: `Cannot delete the folder of this session, because another active session uses it: ${active.map(({ title }) => `“${title}”`).join(", ")}. Keep the folder to archive this session.`,
            }),
          ),
    ),
  );

/** The target of a session folder whose deletion the user confirmed. */
export const requireConfirmedSessionFolder = (
  session: WorkspaceSession,
  confirmation: { workingDirectory: string },
): Effect.Effect<WorkspaceSessionFolderTarget, HostValidationError> => {
  const target = session.executionTarget;
  if (target.kind !== "session_folder")
    return Effect.fail(
      new HostValidationError({
        field: "removeSessionFolder",
        message: "Only a No project session has a session folder.",
      }),
    );
  return confirmation.workingDirectory === target.workingDirectory
    ? Effect.succeed(target)
    : Effect.fail(
        new HostValidationError({
          field: "removeSessionFolder",
          message:
            "The folder of this session changed. Archive the session again to confirm the current folder.",
        }),
      );
};
