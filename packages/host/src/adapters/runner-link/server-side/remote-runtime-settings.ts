import type { RuntimeProfileSettings, UsageSource } from "@openducktor/contracts";
import { Effect } from "effect";
import { RUNTIME_PROFILE_SERVICE_ERRORS } from "../../../application/runtimes/runtime-profile-patch-planner";
import type { RuntimeProfileSettingsPort } from "../../../application/runtimes/runtime-profile-settings";
import {
  HOST_ERRORS,
  type HostError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import type { RunnerPort } from "../../../ports/runner-port";
import { runnerCaller } from "../link-caller";
import { agentRuntimesInput } from "./remote-runner-store";

// The runtime profiles and the Usage index of the runner, for the settings of the server. Each
// method calls one operation of the runner.

export const createRemoteRuntimeProfileSettings = (
  runner: RunnerPort,
): RuntimeProfileSettingsPort => {
  const call = runnerCaller(runner, RUNTIME_PROFILE_SERVICE_ERRORS);
  return {
    listActiveProfiles: () => call("runtimeProfiles.listActive", {}),
    listRemovedSummaries: () => call("runtimeProfiles.listRemovedSummaries", {}),
    planPatch: ({ patch, agentRuntimesPatch }) =>
      call("runtimeProfiles.planPatch", {
        patch,
        agentRuntimesPatch: agentRuntimesInput(agentRuntimesPatch),
      }).pipe(
        Effect.map((plan) => ({
          ...plan,
          secretChangedProfileIds: new Set(plan.secretChangedProfileIds),
        })),
      ),
  };
};

/** The Usage index of the runner, for the settings of the server. */
export const createRemoteUsage = (runner: RunnerPort) => {
  const call = runnerCaller(runner, []);
  return {
    resolveSources: (
      profiles: readonly RuntimeProfileSettings[],
    ): Effect.Effect<UsageSource[], HostOperationErrorAggregate> =>
      call("usage.resolveSources", { profiles }),
    syncCommittedProfiles: (
      profiles: readonly RuntimeProfileSettings[],
      commitSeq: number,
    ): Effect.Effect<void, HostError> =>
      runnerCaller(runner, HOST_ERRORS)("usage.syncCommittedProfiles", {
        profiles,
        commitSeq,
      }).pipe(Effect.asVoid),
  };
};
