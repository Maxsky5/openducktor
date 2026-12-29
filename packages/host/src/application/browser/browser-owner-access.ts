import type { BrowserTabOwner } from "@openducktor/contracts";
import { Effect } from "effect";
import type { GitPort } from "../../ports/git-port";
import type { TaskReader } from "../../ports/task-repository-ports";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import {
  createWorkspaceSessionRecordReader,
  findSavedWorkspaceSession,
} from "../workspaces/workspace-session-record-reader";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";
import { BrowserServiceError } from "./browser-service-error";

export type BrowserOwnerAccessDependencies = {
  runnerId: string;
  settings: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
  git: Pick<GitPort, "canonicalizePath">;
  tasks: Pick<TaskReader, "getTask">;
  workspaceSessions: Pick<WorkspaceSessionStorePort, "get">;
};

/** Checks that the task or active Workspace Session of a tab owner exists in its workspace. */
export const createBrowserOwnerAccess = ({
  runnerId,
  settings,
  git,
  tasks,
  workspaceSessions,
}: BrowserOwnerAccessDependencies) => {
  const sessionRecords = createWorkspaceSessionRecordReader({
    settings,
    git,
    store: workspaceSessions,
  });
  const requireOwner = (
    owner: BrowserTabOwner,
    operation: string,
    /** The owner is the draft of a new Workspace Session, which can have no saved record yet. */
    draft?: true,
  ): Effect.Effect<void, BrowserServiceError> =>
    Effect.gen(function* () {
      yield* settings.getLocalRepoConfig(owner.workspaceId).pipe(
        Effect.mapError(
          (cause) =>
            new BrowserServiceError({
              code: "browser_owner_unavailable",
              operation,
              message: `Workspace ${owner.workspaceId} is not available.`,
              cause,
            }),
        ),
      );
      const readFailure = (cause: { readonly message: string }) =>
        new BrowserServiceError({
          code: "browser_owner_unavailable",
          operation,
          message: `Could not read ${ownerLabel(owner)}: ${cause.message} Open the task or Workspace Session again.`,
          cause,
        });
      if (owner.kind === "task") {
        const task = yield* tasks
          .getTask({
            workspaceId: owner.workspaceId,
            taskId: owner.taskId,
          })
          .pipe(Effect.mapError(readFailure));
        const ownerId = task.runnerId ?? task.pendingRunnerId;
        if (ownerId && ownerId !== runnerId)
          return yield* readFailure({ message: "The task belongs to another runner." });
        return;
      }
      const ref = { workspaceId: owner.workspaceId, sessionId: owner.sessionId };
      const session = draft
        ? yield* findSavedWorkspaceSession(workspaceSessions, ref).pipe(
            Effect.mapError(readFailure),
          )
        : (yield* sessionRecords.recordFor(ref).pipe(Effect.mapError(readFailure))).session;
      if (session !== null && session.runnerId !== runnerId)
        return yield* readFailure({ message: "The Workspace Session belongs to another runner." });
      if (session !== null && session.archivedAt !== null) {
        return yield* new BrowserServiceError({
          code: "browser_owner_unavailable",
          operation,
          message: "This Workspace Session is archived. Restore it before you open browser tabs.",
        });
      }
    });

  return { requireOwner };
};

export type BrowserOwnerAccess = ReturnType<typeof createBrowserOwnerAccess>;

const ownerLabel = (owner: BrowserTabOwner): string =>
  owner.kind === "task" ? `task ${owner.taskId}` : `Workspace Session ${owner.sessionId}`;
