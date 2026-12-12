import type { AgentSessionRecord } from "@openducktor/contracts";
import type { TaskWorkflow } from "@openducktor/workflows";

/**
 * The roles that a whole-task cleanup stops and removes: the roles of the task workflow and the
 * roles of the task sessions. A task that moved to a version without a role keeps the sessions of
 * that role, and the cleanup releases them too.
 */
export const taskCleanupRoles = (
  workflow: TaskWorkflow,
  sessions: readonly AgentSessionRecord[],
): Set<string> =>
  new Set([
    ...workflow.definition.roles.map(({ id }) => id),
    ...sessions.map(({ role }) => role.trim()),
  ]);
export type TaskSessionRecords = {
  taskId: string;
  sessions: AgentSessionRecord[];
};

/** The folders of the task sessions of the cleanup roles, in session order. */
export const cleanupSessionDirectories = (
  sessions: ReadonlyArray<Pick<AgentSessionRecord, "role" | "workingDirectory">>,
  sessionRoles: ReadonlySet<string>,
): string[] =>
  sessions
    .filter((session) => sessionRoles.has(session.role.trim()))
    .map((session) => session.workingDirectory);
