import { UNSAFE_LocationContext } from "react-router";
import {
  AgentOperationsContext,
  AgentSessionHistoryLoadContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
} from "@openducktor/frontend-core/sessions/session-contexts";
import {
  type ContextBinding,
  useContextBinding,
  useWorkspaceScopeBindings,
} from "@/state/workspace-scope-bindings";

export type SessionViewScope = readonly ContextBinding[];

/** Bind a kept view to the workspace and address that its operations own. */
export function useSessionViewScope(): SessionViewScope {
  const location = useContextBinding(UNSAFE_LocationContext);
  const workspaceScope = useWorkspaceScopeBindings();
  const agentOperations = useContextBinding(AgentOperationsContext);
  const agentSessions = useContextBinding(AgentSessionsContext);
  const agentSessionReadModelState = useContextBinding(AgentSessionReadModelStateContext);
  const agentSessionHistoryLoad = useContextBinding(AgentSessionHistoryLoadContext);
  return [
    location,
    ...workspaceScope,
    agentOperations,
    agentSessions,
    agentSessionReadModelState,
    agentSessionHistoryLoad,
  ];
}
