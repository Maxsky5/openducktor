import {
  isRuntimeProfileConfiguredAndEnabled,
  knownRuntimeKindValues,
} from "@openducktor/contracts";
import type { RUNNER_SETTINGS_OPERATIONS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { ServerRunnerSettingsPort } from "../../../application/workspaces/runner-settings-commit";
import type { OperationHandlers } from "../runner-link-operations";
import type { MachineSessionFoldersPort } from "../../../ports/session-folders-port";
import type { RunnerSettingsPort } from "../../../ports/runner-settings-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";
import { requireCheckoutsOutsideSessionFolders } from "../../../application/runner-steps/worktrees/checkout-session-folders";
import { reportedCheckouts } from "../../../application/runner-steps/worktrees/worktree-locations";
import type { UsageIndexPort } from "../../../ports/usage-index-port";
import type { NodeRunnerSessionAutomation } from "./session-automation-operation-handlers";

/**
 * The settings values of the runner store, the runner part of each settings save of the server, and
 * the saved settings that the runner applies after each settings commit of the server.
 */
export const createRunnerSettingsOperationHandlers = ({
  runnerSettings,
  commit,
  worktreeBases,
  sessionFolders,
  usageIndex,
  autoResume,
  composerPredictions,
}: {
  runnerSettings: Pick<RunnerSettingsPort, "readValues">;
  /** Saves the runner part of a reviewed settings save: profiles, machine settings, checkouts. */
  commit: Pick<ServerRunnerSettingsPort, "commitReviewed">;
  /** The worktree bases of the runner, which the read reports with each checkout. */
  worktreeBases: Pick<WorktreeBasesPort, "managedBase">;
  sessionFolders: Pick<MachineSessionFoldersPort, "findInside">;
  usageIndex: Pick<UsageIndexPort, "setEnabledRuntimes">;
  autoResume: Pick<NodeRunnerSessionAutomation["autoResume"], "setEnabled">;
  composerPredictions: Pick<NodeRunnerSessionAutomation["composerPredictions"], "setEnabled">;
}): OperationHandlers<typeof RUNNER_SETTINGS_OPERATIONS> => ({
  "runnerSettings.readValues": () =>
    runnerSettings.readValues().pipe(
      Effect.map((values) => ({
        runnerId: values.runnerId,
        checkouts: Array.from(
          reportedCheckouts(worktreeBases, values.checkouts),
          ([workspaceId, checkout]) => ({ workspaceId, ...checkout }),
        ),
        runtimes: [...values.runtimes].map(([runtimeKind, runtime]) => ({
          runtimeKind,
          ...runtime,
        })),
      })),
    ),
  "runnerSettings.commitReviewed": (input) =>
    requireCheckoutsOutsideSessionFolders({ sessionFolders, worktreeBases }, input.checkouts).pipe(
      Effect.andThen(commit.commitReviewed(input)),
    ),
  "runnerSettings.apply": ({ autoResumeAfterUsageLimits, composerPredictions: predictions }) =>
    Effect.gen(function* () {
      // The runner keeps the runtime machine settings, so it reads the enabled runtimes itself.
      const { runtimes } = yield* runnerSettings.readValues();
      yield* usageIndex.setEnabledRuntimes(
        knownRuntimeKindValues.filter((kind) => {
          const runtime = runtimes.get(kind);
          return runtime !== undefined && isRuntimeProfileConfiguredAndEnabled(runtime);
        }),
      );
      yield* autoResume.setEnabled(autoResumeAfterUsageLimits);
      if (predictions !== undefined) yield* composerPredictions.setEnabled(predictions);
    }),
});
