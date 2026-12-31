import { hashKey, type QueryClient } from "@tanstack/react-query";
import { agentSessionListQueryOptions } from "@openducktor/frontend-core/queries/agent-sessions";
import { workspaceSessionListQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { SessionOwner } from "./session-target";

/** Follow the native session within its original task or saved chat, never by native ID alone. */
export function subscribeSessionMove(
  client: QueryClient,
  workspaceId: string,
  identity: AgentSessionIdentity,
  owner: Exclude<SessionOwner, { kind: "none" }>,
  follow: (next: AgentSessionIdentity) => void,
) {
  const taskKey =
    owner.kind === "task"
      ? agentSessionListQueryOptions({ workspaceId }, owner.taskId).queryKey
      : null;
  const chatKey = workspaceSessionListQueryOptions(workspaceId).queryKey;
  const watch = hashKey(taskKey ?? chatKey);
  const sameNative = (session: { externalSessionId: string | null; runtimeKind: string }) =>
    session.externalSessionId === identity.externalSessionId &&
    session.runtimeKind === identity.runtimeKind;
  const read = () => {
    if (taskKey && owner.kind === "task") {
      return client
        .getQueryData(taskKey)
        ?.find((record) => record.role === owner.role && sameNative(record));
    }
    if (owner.kind !== "chat") return;
    const chat = client
      .getQueryData(chatKey)
      ?.find((record) => record.id === owner.record.id && sameNative(record));
    return (
      chat && {
        ...identity,
        runnerId: chat.runnerId,
        workingDirectory: chat.executionTarget.workingDirectory,
      }
    );
  };
  const update = () => {
    const next = read();
    if (next && next.runnerId !== identity.runnerId) {
      stop();
      follow(next);
    }
  };
  const stop = client.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "success" &&
      event.query.queryHash === watch
    )
      update();
  });
  update();
  return stop;
}
