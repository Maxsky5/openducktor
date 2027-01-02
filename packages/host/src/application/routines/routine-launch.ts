import {
  type RoutineRunReason,
  type RoutineSettings,
  resolveRuntimeProfileId,
  type WorkspaceSessionLaunchResult,
} from "@openducktor/contracts";
import { RUNNER_DURABLE_JOURNAL } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { requireCheckout } from "../../domain/workspace-checkout";
import { type RunnerRegistryPort, withRunner } from "../../ports/runner-registry-port";
import {
  type SessionMessagePartsDependencies,
  sessionMessageParts,
} from "../session-directory/session-message-parts";
import { requireShared } from "../workspaces/shared-repo-settings-reads";
import type { WorkspaceSessionLaunchService } from "../workspaces/workspace-session-launch-service";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";
import { deliveryUnconfirmed, launchFailed } from "../../domain/routines/routine-reasons";

export type RoutineLaunchDependencies = SessionMessagePartsDependencies & {
  registry: Pick<RunnerRegistryPort, "resolve">;
  settings: Pick<WorkspaceSettingsService, "readRepoSettings">;
  launches: Pick<WorkspaceSessionLaunchService, "launch">;
};

export type RoutineLaunchOutcome =
  | { result: "started"; reason: null }
  | { result: "failed"; reason: RoutineRunReason };

/**
 * Only an accepted message proves that the agent got the prompt. The launch gives the prompt back
 * when the runtime did not get it. Without both, a saved session got it without a proof.
 */
const outcomeOf = (result: WorkspaceSessionLaunchResult): RoutineLaunchOutcome => {
  if (result.acceptedMessage) return { result: "started", reason: null };
  return {
    result: "failed",
    reason:
      result.sessionId !== undefined && result.unsentInstruction === undefined
        ? deliveryUnconfirmed
        : launchFailed(result.failure?.message ?? ""),
  };
};

/** Starts the session of a claimed run on its saved runner, with the prompt as first message. */
export const launchRoutineRun = (
  deps: RoutineLaunchDependencies,
  run: { workspaceId: string; runId: string; sessionId: string; settings: RoutineSettings },
): Effect.Effect<RoutineLaunchOutcome> =>
  Effect.gen(function* () {
    const { workspaceId, settings } = run;
    const { model, runnerId } = settings;
    const { runtimeKind } = model;
    const runtimeProfileId = resolveRuntimeProfileId(runtimeKind, model.runtimeProfileId);
    // The launch must recover after a lost link, as an Autopilot launch does.
    const connection = yield* deps.registry.resolve(
      { runnerId, workspaceId },
      RUNNER_DURABLE_JOURNAL,
    );
    return yield* withRunner(
      connection,
      Effect.gen(function* () {
        const { repoPath } = yield* requireCheckout(
          yield* requireShared(yield* deps.settings.readRepoSettings(workspaceId), []),
          runnerId,
        );
        const parts = yield* sessionMessageParts(
          deps,
          { runnerId, workspaceId, runtimeKind, runtimeProfileId, workingDirectory: repoPath },
          settings.prompt,
        );
        const request = {
          runnerId,
          workspaceId,
          draftId: run.runId,
          sessionId: run.sessionId,
          title: settings.name,
          runtimeKind,
          runtimeProfileId,
          selectedModel: { ...model, runtimeProfileId },
          customAgentRoleId: settings.customAgentRoleId,
          targetBranch: settings.targetBranch,
          parts,
        };
        return yield* deps.launches.launch(
          settings.workLocation === "current_checkout"
            ? { ...request, location: "local_repo_root" }
            : {
                ...request,
                location: "local_worktree",
                worktree: { mode: "from_name", name: "", branchName: null },
              },
        );
      }),
    );
  }).pipe(
    Effect.map(outcomeOf),
    Effect.catch((cause) =>
      Effect.succeed<RoutineLaunchOutcome>({
        result: "failed",
        reason: launchFailed(cause.message),
      }),
    ),
  );
