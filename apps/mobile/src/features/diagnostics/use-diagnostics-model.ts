import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  buildDiagnosticsPanelModel,
  type DiagnosticsPanelModel,
} from "@openducktor/frontend-core/diagnostics/diagnostics-panel-model";
import { useDiagnosticsChecks } from "@openducktor/frontend-core/diagnostics/use-diagnostics-checks";
import { useHostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { useMemo } from "react";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { useCommandGate } from "@/host-session/active-session-context";

export type DiagnosticsScreenModel = {
  model: DiagnosticsPanelModel;
  runner: ReturnType<typeof useRunnerSelection>;
  isRefreshing: boolean;
  refresh: () => Promise<void>;
};

/**
 * The desktop diagnostics model for the host of this connection and the workspace that this app
 * shows. It only reads checks; host settings stay in the desktop and web apps.
 */
export function useDiagnosticsModel(): DiagnosticsScreenModel {
  const {
    allRuntimeDefinitions: runtimeDefinitions,
    isLoadingRuntimeDefinitions,
    runtimeDefinitionsError,
  } = useRuntimeAvailabilityContext();
  const { selectedWorkspace } = useMobileWorkspaces();
  const runner = useRunnerSelection();
  const { runnerId, ready } = runner;
  const runtimeStatus = useHostRuntimeStatusContext(runnerId);
  const connectionLive = useCommandGate().open;
  const checks = useDiagnosticsChecks({
    runnerId: ready ? runnerId : null,
    activeWorkspace: selectedWorkspace,
    refreshHostRuntimeStatus: runtimeStatus.refresh,
  });
  const { pathCheck, gitCheck, checksWorkspaceId, taskStoreCheck } = checks;
  const model = useMemo(
    () =>
      buildDiagnosticsPanelModel({
        runner,
        connectionLive,
        runtimeDefinitions,
        isLoadingRuntimeDefinitions,
        runtimeDefinitionsError,
        runtimeStatus,
        pathCheck,
        gitCheck,
        workspace: selectedWorkspace,
        checksWorkspaceId,
        taskStoreCheck,
      }),
    [
      runtimeDefinitions,
      checksWorkspaceId,
      connectionLive,
      gitCheck,
      isLoadingRuntimeDefinitions,
      pathCheck,
      runtimeDefinitionsError,
      runner,
      runtimeStatus,
      selectedWorkspace,
      taskStoreCheck,
    ],
  );
  return { model, runner, isRefreshing: checks.isRefreshingChecks, refresh: checks.refreshChecks };
}
