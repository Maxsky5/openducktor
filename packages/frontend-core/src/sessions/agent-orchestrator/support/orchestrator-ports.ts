import type { QueryClient } from "@tanstack/react-query";
import type { HostConnection } from "../../../connection/host-connection";
import type { AgentSessionReadPort } from "../../../queries/agent-sessions";
import type { HostClient } from "@openducktor/host-client";

type AgentOrchestratorLiveSessionHostPort = Pick<
  HostClient,
  | "agentSessionLiveLoadContext"
  | "agentSessionLiveRead"
  | "agentSessionLiveReplyApproval"
  | "agentSessionLiveReplyQuestion"
  | "agentSessionLiveAllowDeniedAction"
> &
  Pick<HostConnection, "observeAgentSessionLive">;

export type AgentOrchestratorDependencies = {
  queryClient: QueryClient;
  hostPort: AgentSessionReadPort;
  liveSessionHostPort: AgentOrchestratorLiveSessionHostPort;
};
