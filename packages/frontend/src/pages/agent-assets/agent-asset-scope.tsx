import type { WorkspaceRef } from "@openducktor/contracts";
import {
  type AgentAssetActions,
  useAgentAssetActions,
} from "@openducktor/frontend-core/agent-assets/agent-asset-actions";
import { createContext, type ReactElement, type ReactNode, use, useMemo } from "react";

type AgentAssetScope = {
  readonly workspace: WorkspaceRef | null;
  readonly repoPath: string | null;
  readonly actions: AgentAssetActions;
};

const AgentAssetScopeContext = createContext<AgentAssetScope | null>(null);

export function AgentAssetScopeProvider({
  workspace,
  children,
}: {
  workspace: WorkspaceRef | null;
  children: ReactNode;
}): ReactElement {
  const actions = useAgentAssetActions(workspace);
  const scope = useMemo(
    () => ({ workspace, repoPath: workspace?.repoPath ?? null, actions }),
    [workspace, actions],
  );
  return <AgentAssetScopeContext value={scope}>{children}</AgentAssetScopeContext>;
}

export const useAgentAssetScope = (): AgentAssetScope => {
  const scope = use(AgentAssetScopeContext);
  if (!scope) throw new Error("Agent asset components need an AgentAssetScopeProvider.");
  return scope;
};
