import type { RunnerMachineReads } from "../application/notifications/runner-resource-observer";
import { unexpectedEffectCall } from "./service-test-doubles";

/** For a notification test without a runner that reports its resources. */
export const unusedRunnerMachines: RunnerMachineReads = {
  resources: unexpectedEffectCall("runner machines", "resources"),
  checkouts: unexpectedEffectCall("runner machines", "checkouts"),
};
