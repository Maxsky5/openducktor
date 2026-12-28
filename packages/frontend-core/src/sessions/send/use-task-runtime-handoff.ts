import type {
  AgentChatRef,
  AgentSessionRecord,
  HandoffLink,
  SessionOperationObservation,
  WorkspaceRef,
} from "@openducktor/contracts";
import { useMemo } from "react";
import { useSubagentInventory } from "../../queries/subagents";
import { useSideChatInventory } from "../../queries/side-chats";
import { useQuery } from "@tanstack/react-query";
import { skippedQueryOptions } from "../../queries/skipped-query";
import { agentSessionListQueryOptions, agentSessionQueryKeys } from "../../queries/agent-sessions";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import { useStableAgentSessionIdentity } from "../../lib/use-stable-agent-session-identity";
import { handoffLinksWithAcceptance, useHandoffObservation } from "./runtime-handoff";
import {
  matchesAgentSessionIdentity,
  handoffLinkIdentities,
  handoffNativeSessionOf,
} from "../../lib/agent-session-identity";

type TaskHandoffScope = WorkspaceRef & { taskId: string; role: string };

const EMPTY_RECORDS: readonly AgentSessionRecord[] = [];
const EMPTY_LINKS: readonly HandoffLink[] = [];

export const useTaskRuntimeHandoff = (
  scope: TaskHandoffScope | null,
  inputIdentity: AgentSessionIdentity | null,
) => {
  const workspaceId = scope?.workspaceId ?? null;
  const taskId = scope?.taskId ?? null;
  const role = scope?.role ?? null;
  const stableScope = useMemo<TaskHandoffScope | null>(
    () => (workspaceId && taskId && role ? { workspaceId, taskId, role } : null),
    [role, taskId, workspaceId],
  );
  const identity = useStableAgentSessionIdentity(inputIdentity);
  const records = useQuery(
    stableScope
      ? agentSessionListQueryOptions(stableScope, stableScope.taskId)
      : skippedQueryOptions<
          import("@openducktor/contracts").AgentSessionRecord[],
          ReturnType<typeof agentSessionQueryKeys.list>
        >({
          queryKey: agentSessionQueryKeys.list({ workspaceId: "" }, ""),
          staleTime: Number.POSITIVE_INFINITY,
        }),
  );
  const { sideChats } = useSideChatInventory(stableScope);
  const { children } = useSubagentInventory(stableScope);
  const observed = useHandoffObservation(identity, workspaceId);
  const recordData = records.data ?? EMPTY_RECORDS;
  return useMemo(() => {
    if (!stableScope || !identity) return null;
    const linked = [...sideChats, ...children].find(
      (chat) =>
        chat.kind === "task_session" &&
        chat.parent.taskId === stableScope.taskId &&
        chat.records.some((entry) => matchesAgentSessionIdentity(entry, identity)),
    );
    return taskHandoffForSession(
      stableScope,
      identity,
      linked?.kind === "task_session" ? linked.records : recordData,
      observed,
    );
  }, [children, identity, observed, recordData, sideChats, stableScope]);
};

export function readTaskHandoff(
  observed: SessionOperationObservation | undefined,
  scope: {
    workspaceId: string | null;
    taskId: string | undefined;
    role: string | null;
  },
) {
  const handoff = observed?.handoff;
  if (!handoff || handoff.chat.kind !== "task_session") return null;
  const { chat } = handoff;
  return chat.workspaceId === scope.workspaceId &&
    chat.taskId === scope.taskId &&
    chat.role === scope.role
    ? { chat, link: handoff.acceptedLink, committed: handoff.committed }
    : null;
}

function taskHandoffForSession(
  scope: TaskHandoffScope,
  identity: AgentSessionIdentity,
  records: readonly AgentSessionRecord[],
  observed: SessionOperationObservation | undefined,
) {
  const accepted = readTaskHandoff(observed, scope);
  const link = accepted?.link;
  // Each session of a handoff runs on the runner of the session.
  const { runnerId } = identity;
  const anchor = link ? { ...accepted.chat.first, runnerId } : identity;
  const record =
    records.find(
      (record) =>
        record.role === scope.role &&
        record.handoff?.links.some((item) =>
          matchesAgentSessionIdentity(handoffLinkIdentities(item).to, identity),
        ),
    ) ??
    records.find(
      (record) => record.role === scope.role && matchesAgentSessionIdentity(record, anchor),
    );
  const first = record ? handoffNativeSessionOf(record) : accepted?.chat.first;
  if (!first) return null;
  const chat: Extract<AgentChatRef, { kind: "task_session" }> = {
    ...scope,
    kind: "task_session",
    first,
  };
  const savedLinks = record?.handoff?.links;
  const links = handoffLinksWithAcceptance(savedLinks, link) ?? EMPTY_LINKS;
  const active: AgentSessionIdentity = { ...(links.at(-1)?.to ?? first), runnerId };
  const activeRuntimeProfileId = links.at(-1)?.to.runtimeProfileId ?? record?.runtimeProfileId;
  return {
    chat,
    links,
    active,
    activeRuntimeProfileId,
    savedActive: { ...(savedLinks?.at(-1)?.to ?? link?.from ?? first), runnerId },
  };
}
