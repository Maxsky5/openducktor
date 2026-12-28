import { useCallback, useMemo } from "react";
import type { RuntimeKind } from "@openducktor/contracts";
import {
  allRuntimeReadinessTarget,
  deriveRuntimeReadiness,
  type RuntimeReadinessSnapshot,
  type RuntimeReadinessTarget,
} from "./runtime-readiness";
import { useRuntimeAvailabilityContext } from "../app-state/app-state-contexts";
import {
  useHostRuntimeStatusContext,
  useHostRuntimeStatusDirectory,
} from "../sessions/session-contexts";

type UseRuntimeReadinessArgs = {
  hasWorkspace: boolean;
  runnerId?: string | null | undefined;
  runtimeTarget?: RuntimeReadinessTarget;
};

export type RuntimeReadiness = RuntimeReadinessSnapshot & {
  isLoadingChecks: boolean;
  /** Reads host runtime status again. It never starts or restarts a runtime. */
  refreshChecks: () => Promise<void>;
};

export function useRuntimeReadiness({
  hasWorkspace,
  runnerId,
  runtimeTarget = allRuntimeReadinessTarget,
}: UseRuntimeReadinessArgs): RuntimeReadiness {
  const {
    allRuntimeDefinitions: runtimeDefinitions,
    isLoadingRuntimeDefinitions,
    runtimeDefinitionsError,
  } = useRuntimeAvailabilityContext(runnerId);
  const runtimeStatus = useHostRuntimeStatusContext(runnerId);
  const { isRefreshing, refresh } = runtimeStatus;
  const { state, message } = deriveRuntimeReadiness({
    hasWorkspace,
    runtimeDefinitions,
    isLoadingRuntimeDefinitions,
    runtimeDefinitionsError,
    runtimeStatus,
    runtimeTarget,
  });

  return useMemo(
    () => ({
      state,
      message,
      isLoadingChecks: isRefreshing,
      refreshChecks: refresh,
    }),
    [isRefreshing, message, refresh, state],
  );
}

/** A function that tells whether a runtime is ready for agent sessions now. */
export function useIsRuntimeReady(): (runtimeKind: RuntimeKind, runnerId: string) => boolean {
  const {
    allRuntimeDefinitions: runtimeDefinitions,
    isLoadingRuntimeDefinitions,
    runtimeDefinitionsError,
  } = useRuntimeAvailabilityContext();
  const runtimeStatus = useHostRuntimeStatusDirectory();
  return useCallback(
    (runtimeKind: RuntimeKind, runnerId: string) =>
      deriveRuntimeReadiness({
        hasWorkspace: true,
        runtimeDefinitions,
        isLoadingRuntimeDefinitions,
        runtimeDefinitionsError,
        runtimeStatus: runtimeStatus.forRunner(runnerId),
        runtimeTarget: { kind: "runtime", runtimeKind },
      }).state === "ready",
    [runtimeDefinitions, isLoadingRuntimeDefinitions, runtimeDefinitionsError, runtimeStatus],
  );
}
