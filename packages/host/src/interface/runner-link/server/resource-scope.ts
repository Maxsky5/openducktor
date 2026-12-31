import type {
  RunnerOperationName,
  RunnerOperationResult,
} from "@openducktor/contracts/runner-link";
import {
  hostCommandInputRecordSchema,
  type HostCommandInputRecord,
  type HostCommandResult,
  type RelayedRunnerCommandName,
} from "@openducktor/contracts";
import { z } from "zod";

const resources = [
  "screenshot",
  "sessions",
  "agentSessions",
  "liveSession",
  "sessionOperations",
  "acceptedInput",
  "messageQueues",
  "submissionAcknowledgements",
  "taskCompletions",
  "usageLimitAutoResumes",
  "acknowledgement",
  "autoResume",
  "handoff",
  "links",
  "acceptedLink",
  "repositoryScope",
  "terminals",
  "tab",
  "tabs",
  "impact",
  "runtimeOperationFailure",
  "list",
  "context",
  "intent",
  "parent",
  "child",
  "link",
  "record",
  "records",
  "queue",
  "snooze",
  "subagentRuns",
  "workspace",
  "workspaces",
  "input",
  "scope",
  "sessionScope",
  "sessionRef",
  "ref",
  "target",
  "request",
  "filter",
  "owner",
  "session",
  "sideChat",
  "summary",
  "observation",
  "chat",
  "event",
  "caller",
] as const;

const id = z.string();
const ids = z.array(id);
const readId = (
  record: HostCommandInputRecord,
  field: "taskId" | "sessionId" | "runnerId" | "workspaceId",
) => (record[field] === undefined ? undefined : id.safeParse(record[field]).data);

/** Only follow protocol resource fields. User messages and metadata have no routing authority. */
export const resourceScope = (args: HostCommandInputRecord) => {
  const runnerIds = new Set<string>();
  const workspaceIds = new Set<string>();
  let taskId: string | undefined;
  let sessionId: string | undefined;
  const pending = [args];
  while (pending.length) {
    const item = pending.pop()!;
    taskId ??= readId(item, "taskId");
    sessionId ??= readId(item, "sessionId");
    const runner = readId(item, "runnerId");
    if (runner !== undefined) runnerIds.add(runner);
    const workspace = readId(item, "workspaceId");
    if (workspace !== undefined) workspaceIds.add(workspace);
    if (item.workspaceIds !== undefined) {
      const list = ids.safeParse(item.workspaceIds);
      if (list.success) for (const workspace of list.data) workspaceIds.add(workspace);
    }
    for (const name of resources) {
      const child = item[name];
      if (!child) continue;
      for (const value of Array.isArray(child) ? child : [child]) {
        const record = hostCommandInputRecordSchema.safeParse(value);
        if (record.success) pending.push(record.data);
      }
    }
  }
  return { runnerIds, workspaceIds, taskId, sessionId };
};

export const referencesOtherRunner = (runnerIds: ReadonlySet<string>, expected: string) => {
  for (const id of runnerIds) if (id !== expected) return true;
  return false;
};

export type RunnerReply =
  | HostCommandResult<RelayedRunnerCommandName>
  | RunnerOperationResult<RunnerOperationName>
  | z.JSONType;

/** A runner may return one resource or a list of resources in a typed operation result. */
export function hasForeignRunner(result: RunnerReply, runnerId: string) {
  for (const entry of Array.isArray(result) ? result : [result]) {
    const record = hostCommandInputRecordSchema.safeParse(entry);
    if (!record.success) continue;
    if (referencesOtherRunner(resourceScope(record.data).runnerIds, runnerId)) return true;
  }
  return false;
}
