import type {
  AgentSessionRecord,
  RunnersListResult,
  SideChat,
  SubagentLink,
  WorkspaceSession,
} from "@openducktor/contracts";
import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import { agentSessionQueryKeys } from "./agent-sessions";
import { sessionDirectoryQueryKeys } from "./session-directory";
import { sessionSnoozeQueryKeys } from "./session-snoozes";
import { sideChatQueryKeys } from "./side-chats";
import { subagentQueryKeys } from "./subagents";
import { workspaceSessionQueryKeys } from "./workspace-sessions";

const ownerOf = (entry: SideChat | SubagentLink) =>
  entry.kind === "workspace_session" ? entry.record.runnerId : entry.records[0]?.runnerId;

/**
 * The server deletes the sessions of a runner with its registration, and sends no event for each
 * one. A runner that left the list thus takes its cached sessions with it.
 */
export function dropRemovedRunners(
  client: QueryClient,
  previous: RunnersListResult | undefined,
  next: RunnersListResult,
) {
  const registered = new Set(next.runners.map((row) => row.runnerId));
  const removed = new Set<unknown>(
    previous?.runners.flatMap((row) => (registered.has(row.runnerId) ? [] : [row.runnerId])),
  );
  if (!removed.size) return;
  const drop = <T>(filters: QueryFilters, runnerOf: (entry: T) => string | undefined) =>
    client.setQueriesData<T[]>(filters, (entries) => {
      const kept = entries?.filter((entry) => !removed.has(runnerOf(entry)));
      // No update keeps the freshness of a list without these sessions.
      return kept?.length === entries?.length ? undefined : kept;
    });
  drop<WorkspaceSession>(
    {
      queryKey: workspaceSessionQueryKeys.all,
      predicate: ({ queryKey: [, , list] }) => list === "active" || list === "archived",
    },
    (record) => record.runnerId,
  );
  drop<AgentSessionRecord>({ queryKey: agentSessionQueryKeys.all }, (record) => record.runnerId);
  drop<SideChat>({ queryKey: sideChatQueryKeys.all }, ownerOf);
  drop<SubagentLink>({ queryKey: subagentQueryKeys.all }, ownerOf);
  // A read that started before the removal can still return these sessions.
  for (const queryKey of [
    workspaceSessionQueryKeys.all,
    sideChatQueryKeys.all,
    subagentQueryKeys.all,
    sessionSnoozeQueryKeys.all,
    sessionDirectoryQueryKeys.all,
  ])
    void client.invalidateQueries({ queryKey });
  client.removeQueries({
    type: "inactive",
    predicate: ({ queryKey }) => queryKey.some((part) => removed.has(part)),
  });
}
