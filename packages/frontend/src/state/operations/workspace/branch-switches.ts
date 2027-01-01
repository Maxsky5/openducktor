import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { runnerWorkspaceKey } from "@openducktor/core";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { createListeners } from "@openducktor/frontend-core/lib/listeners";
import { perConnection } from "@openducktor/frontend-core/lib/per-connection";
import { createInFlightWork } from "@openducktor/frontend-core/lib/use-async-activity-tracker";
import { useSyncExternalStore } from "react";

/**
 * The repository branch switches that run now, by checkout. Each view of a checkout sees them, also
 * when another view started the switch.
 */
export const branchSwitchesOf = perConnection(() => {
  const { notify, subscribe } = createListeners();
  return { ...createInFlightWork(notify), subscribe };
});

export const useIsSwitchingBranch = (checkout: RunnerWorkspaceRef | null): boolean => {
  const switches = branchSwitchesOf(useClientConnection());
  const read = () => checkout !== null && switches.hasInFlight(runnerWorkspaceKey(checkout));
  return useSyncExternalStore(switches.subscribe, read, read);
};
