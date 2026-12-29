import { useSessionStartTarget, type LaunchWorkspace } from "./use-session-start-target";
import { useState } from "react";
import type { SessionStartModalIntent } from "./session-start-modal-types";
import { useSessionStartModalState } from "./use-session-start-modal-state";

export function useSessionStartModalCoordinator(workspace: LaunchWorkspace | null) {
  const [intent, setIntent] = useState<SessionStartModalIntent | null>(null);
  const target = useSessionStartTarget(workspace, intent);
  const modalState = useSessionStartModalState({
    intent,
    setIntent,
    branches: target.branches,
    repoSettings: target.repoSettings,
    workspaceCheckout: target.workspaceCheckout,
  });

  return {
    ...target,
    ...modalState,
  };
}
