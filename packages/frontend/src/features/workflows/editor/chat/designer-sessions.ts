import { BUILTIN_WORKFLOW_DESIGNER_ROLE_ID, type WorkspaceSession } from "@openducktor/contracts";

/** The active `Workflow designer` sessions of a workspace, in the order of the session list. */
export const designerSessionsOf = (sessions: readonly WorkspaceSession[]): WorkspaceSession[] =>
  sessions.filter(
    (session) =>
      session.archivedAt === null && session.roleSnapshot?.id === BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  );
