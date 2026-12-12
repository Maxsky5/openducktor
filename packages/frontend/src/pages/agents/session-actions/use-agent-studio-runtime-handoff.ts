import type { WorkspaceRef } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  matchesAgentSessionIdentity,
  handoffLinkIdentities,
} from "@openducktor/frontend-core/lib/agent-session-identity";
import { useAgentSessionsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  subscribeHandoffCommit,
  useRuntimeHandoff,
} from "@openducktor/frontend-core/sessions/send/runtime-handoff";
import { useTaskRuntimeHandoff } from "@openducktor/frontend-core/sessions/send/use-task-runtime-handoff";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useEffect, useEffectEvent } from "react";
import {
  toAgentStudioSessionSelection,
  type SelectAgentStudioSelection,
} from "../shell/agent-studio-selection-state";

export function useAgentStudioRuntimeHandoff(
  scope: (WorkspaceRef & { taskId: string; role: string | null }) | null,
  identity: AgentSessionIdentity | null,
  handoffSource: AgentSessionIdentity | undefined,
  select: SelectAgentStudioSelection,
) {
  const role = scope?.role;
  const taskId = scope?.taskId;
  const workspaceId = scope?.workspaceId;
  const handoff = useTaskRuntimeHandoff(
    scope && taskId && role ? { ...scope, role } : null,
    identity,
  );
  const active = handoff && matchesAgentSessionIdentity(identity, handoff.active);
  const connection = useClientConnection();
  const sessions = useAgentSessionsContext();
  const navigate = useEffectEvent(select);
  const source = handoffSource ?? identity;
  useEffect(() => {
    if (!source || !taskId || !role || !workspaceId) return;
    return subscribeHandoffCommit(connection, sessions, workspaceId, source, (link) => {
      navigate(toAgentStudioSessionSelection({ ...handoffLinkIdentities(link).to, taskId, role }));
    });
  }, [connection, source, workspaceId, role, sessions, taskId]);
  return useRuntimeHandoff(
    active ? (handoff?.chat ?? null) : null,
    source,
    handoff?.activeRuntimeProfileId,
  );
}
