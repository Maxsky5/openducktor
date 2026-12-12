import type { SessionToolLine } from "@openducktor/frontend-core/sessions/messages/session-tool-call";

/**
 * The words that a screen reader says for the summary of a session tool line: the session, the
 * search text, the task, what the call found, and its status.
 */
export const sessionToolSummaryText = (line: SessionToolLine): string =>
  [line.target?.label ?? null, line.query, line.taskId, line.count, line.status?.label ?? null]
    .filter((part) => part !== null && part.length > 0)
    .join(", ");
