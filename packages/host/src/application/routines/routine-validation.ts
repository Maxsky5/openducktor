import {
  holdsMessageContext,
  MESSAGE_CONTEXT_ENVELOPE_OPEN,
  resolveRuntimeProfileId,
  type RoutineSettings,
  routineTargetBranchProblem,
} from "@openducktor/contracts";
import { exactModelProblem } from "@openducktor/core";
import { Effect } from "effect";
import { targetBranchRef, canonicalTargetBranch } from "../../domain/task/task-branch-policy";
import { requireCheckout } from "../../domain/workspace-checkout";
import { HostValidationError, toHostOperationError } from "../../effect/host-errors";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";
import type { GitPort } from "../../ports/git-port";
import {
  checkoutCandidates,
  type RunnerRegistryPort,
  withRunner,
} from "../../ports/runner-registry-port";
import type { RuntimeRegistryCallsPort } from "../../ports/runtime-registry-port";
import type { ReadModelPreferences } from "../runtimes/runtime-model-selection";
import { requireShared } from "../workspaces/shared-repo-settings-reads";
import { findWorkspaceSessionRole } from "../workspaces/find-workspace-session-role";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";

export type RoutineValidationDependencies = {
  registry: Pick<RunnerRegistryPort, "list" | "listBindings" | "resolve">;
  settings: Pick<WorkspaceSettingsService, "listCustomAgentRoles" | "readRepoSettings">;
  readModelPreferences: ReadModelPreferences;
  queries: Pick<AgentRuntimeQueryPort, "loadRuntimeCatalog">;
  runtime: Pick<RuntimeRegistryCallsPort, "status">;
  git: Pick<GitPort, "referenceExists">;
};

const invalid = (field: keyof RoutineSettings, message: string) =>
  new HostValidationError({ field, message });

/** The problems that only the runner can see: its checkout, the target branch, and the model. */
const validateOnRunner = (
  deps: RoutineValidationDependencies,
  workspaceId: string,
  { model, runnerId, targetBranch, workLocation }: RoutineSettings,
) =>
  Effect.gen(function* () {
    const { repoPath } = yield* requireCheckout(
      yield* requireShared(yield* deps.settings.readRepoSettings(workspaceId), []),
      runnerId,
    ).pipe(Effect.mapError((cause) => invalid("runnerId", cause.message)));
    if (
      workLocation === "new_worktree" &&
      !(yield* deps.git.referenceExists(repoPath, targetBranchRef(targetBranch)))
    )
      return yield* invalid(
        "targetBranch",
        `The target branch ${canonicalTargetBranch(targetBranch)} does not exist in the checkout of this runner. Fetch it or select another branch.`,
      );
    const { runtimeKind } = model;
    const runtimeProfileId = resolveRuntimeProfileId(runtimeKind, model.runtimeProfileId);
    const profile = yield* deps
      .readModelPreferences(runtimeKind, runtimeProfileId)
      .pipe(Effect.mapError((cause) => invalid("model", cause.message)));
    // A harness that is not ready has no catalog. Its model problem shows at the start of a run.
    if ((yield* deps.runtime.status(runtimeProfileId))?.state !== "ready") return;
    const { models } = yield* deps.queries
      .loadRuntimeCatalog({
        runnerId,
        workspaceId,
        runtimeKind,
        runtimeProfileId,
        workingDirectory: repoPath,
        modelsOnly: true,
      })
      .pipe(Effect.mapError((cause) => toHostOperationError(cause, "routines.checkModel")));
    if (models?.status !== "available")
      return yield* invalid(
        "model",
        `Cannot check the models of “${profile.name}”. ${models?.message ?? "The harness returned no model catalog."} Check Settings > Agent runtimes.`,
      );
    const problem = exactModelProblem(profile, models.catalog, model);
    if (problem) return yield* invalid("model", problem);
  });

/**
 * Checks the settings of a Routine, except its schedule. The page and the agent tools use this one
 * check. The `field` of a failure names the setting. When the runner is offline, the problems of
 * its checkout and its model show at the start of a run.
 */
export const validateRoutineSettings = (
  deps: RoutineValidationDependencies,
  workspaceId: string,
  settings: RoutineSettings,
) =>
  Effect.gen(function* () {
    const { prompt, customAgentRoleId, runnerId, targetBranch, workLocation } = settings;
    // Only OpenDucktor writes the context envelope, so a saved prompt cannot forge a user comment.
    if (holdsMessageContext(prompt))
      return yield* invalid(
        "prompt",
        `The prompt holds the OpenDucktor context marker ${MESSAGE_CONTEXT_ENVELOPE_OPEN}. Remove it.`,
      );
    const targetProblem = routineTargetBranchProblem(workLocation, targetBranch);
    if (targetProblem) return yield* invalid("targetBranch", targetProblem);
    if (
      customAgentRoleId !== null &&
      (yield* findWorkspaceSessionRole(deps.settings, customAgentRoleId)) === null
    )
      return yield* invalid(
        "customAgentRoleId",
        "The selected custom role no longer exists. Select another role or No role.",
      );
    const runner = (yield* checkoutCandidates(deps.registry, workspaceId)).find(
      (row) => row.runnerId === runnerId,
    );
    if (!runner)
      return yield* invalid(
        "runnerId",
        "The selected runner has no checkout of this repository. Select another runner.",
      );
    if (runner.status !== "online") return;
    const connection = yield* deps.registry.resolve({ runnerId, workspaceId });
    yield* withRunner(connection, validateOnRunner(deps, workspaceId, settings));
  });
