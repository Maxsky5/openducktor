import { NO_PROJECT_WORKSPACE_ID, type WorkspaceSessionFolderTarget } from "@openducktor/contracts";
import { and, eq } from "drizzle-orm";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import { workspaceSessions } from "./sqlite-workspace-session-schema";

/** Saves the state of a folder on each record that uses it, also on archived records. */
export const saveSessionFolderState = (
  session: HostDatabaseSession,
  runnerId: string,
  { workingDirectory, folderState }: Omit<WorkspaceSessionFolderTarget, "kind">,
) =>
  session.execute(
    (db) =>
      db
        .update(workspaceSessions)
        .set({ worktreeState: folderState })
        .where(
          and(
            eq(workspaceSessions.workspaceId, NO_PROJECT_WORKSPACE_ID),
            eq(workspaceSessions.runnerId, runnerId),
            eq(workspaceSessions.workingDirectory, workingDirectory),
          ),
        ),
    "workspaceSessionStore.folderState",
  );
