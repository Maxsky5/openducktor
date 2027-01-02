import type { RunnerSummary, RuntimeProfileEntry } from "@openducktor/contracts";
import { use, useCallback } from "react";
import { RuntimeDefinitionsContext } from "../app-state/app-state-contexts";
import { useOptionalHostRuntimeStatusDirectory } from "../sessions/session-contexts";

/**
 * Reads the runtime profiles that an online runner reported, or null while they are unknown. A
 * runner without an enabled profile reported its profiles too, so its models are known to be missing.
 */
export function useReportedProfiles(): (
  runner: Pick<RunnerSummary, "runnerId" | "status"> | undefined,
) => RuntimeProfileEntry[] | null {
  const directory = useOptionalHostRuntimeStatusDirectory();
  const isLoading = use(RuntimeDefinitionsContext)?.isLoadingRuntimeDefinitions ?? false;
  return useCallback(
    (runner) => {
      if (runner?.status !== "online" || !directory || isLoading) return null;
      const profiles = Object.values(directory.forRunner(runner.runnerId).profilesById ?? {});
      return profiles.length ? profiles : null;
    },
    [directory, isLoading],
  );
}
