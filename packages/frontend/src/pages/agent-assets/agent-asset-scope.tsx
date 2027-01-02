import type { AgentAssetScope as AgentAssetHostScope, WorkspaceRef } from "@openducktor/contracts";
import {
  type AgentAssetActions,
  useAgentAssetActions,
} from "@openducktor/frontend-core/agent-assets/agent-asset-actions";
import type { WorkspaceAccessRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { createContext, type ReactElement, type ReactNode, use, useMemo } from "react";

type AgentAssetScope = {
  readonly workspace: WorkspaceRef | null;
  /** The active workspace on the runner of the assets. No project has only the user level. */
  readonly checkout: WorkspaceAccessRef | null;
  readonly repoPath: string | null;
  readonly actions: AgentAssetActions;
};

const AgentAssetScopeContext = createContext<AgentAssetScope | null>(null);

export function AgentAssetScopeProvider({
  scope,
  checkout,
  children,
}: {
  scope: AgentAssetHostScope;
  checkout: WorkspaceAccessRef | null;
  children: ReactNode;
}): ReactElement {
  const actions = useAgentAssetActions(scope);
  const value = useMemo(
    () => ({
      workspace: scope.workspace,
      checkout,
      repoPath: checkout?.repoPath ?? null,
      actions,
    }),
    [scope.workspace, checkout, actions],
  );
  return <AgentAssetScopeContext value={value}>{children}</AgentAssetScopeContext>;
}

export const useAgentAssetScope = (): AgentAssetScope => {
  const scope = use(AgentAssetScopeContext);
  if (!scope) throw new Error("Agent asset components need an AgentAssetScopeProvider.");
  return scope;
};
