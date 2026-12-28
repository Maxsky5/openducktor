import { useCallback, useMemo } from "react";
import type { RuntimeKind } from "@openducktor/contracts";
import {
  allRuntimeReadinessTarget,
  deriveRuntimeReadiness,
  type RuntimeReadinessSnapshot,
  type RuntimeReadinessTarget,
} from "./runtime-readiness";
import { useRuntimeAvailabilityContext } from "../app-state/app-state-contexts";
import { useHostRuntimeStatusContext } from "../sessions/session-contexts";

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
  const { allRuntimeDefinitions, isLoadingRuntimeDefinitions, runtimeDefinitionsError } =
    useRuntimeAvailabilityContext(runnerId);
  const runtimeStatus = useHostRuntimeStatusContext(runnerId);
  const { isRefreshing, refresh } = runtimeStatus;
  const { state, message } = deriveRuntimeReadiness({
    hasWorkspace,
    runtimeDefinitions: allRuntimeDefinitions,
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
export function useIsRuntimeReady(
  runnerId?: string | null,
): (runtimeKind: RuntimeKind, owner?: string) => boolean {
  const { allRuntimeDefinitions, isLoadingRuntimeDefinitions, runtimeDefinitionsError } =
    useRuntimeAvailabilityContext(runnerId);
  const runtimeStatus = useHostRuntimeStatusContext(runnerId);
  return useCallback(
    (runtimeKind: RuntimeKind, owner?: string) =>
      deriveRuntimeReadiness({
        hasWorkspace: true,
        runtimeDefinitions: allRuntimeDefinitions,
        isLoadingRuntimeDefinitions,
        runtimeDefinitionsError,
        runtimeStatus:
          owner && runtimeStatus.forRunner ? runtimeStatus.forRunner(owner) : runtimeStatus,
        runtimeTarget: { kind: "runtime", runtimeKind },
      }).state === "ready",
    [allRuntimeDefinitions, isLoadingRuntimeDefinitions, runtimeDefinitionsError, runtimeStatus],
  );
}
