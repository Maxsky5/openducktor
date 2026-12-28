import type { AgentRuntimesPatch } from "@openducktor/contracts";
import type { RunnerOperationInput } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { ReviewedRunnerSettingsCommit } from "../../../application/workspaces/runner-settings-commit";
import type { RunnerPort } from "../../../ports/runner-port";
import type { TaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type {
  WorkspaceCheckoutRecord,
  WorkspaceCheckoutsPort,
} from "../../../ports/workspace-checkouts-port";
import type { HostOperationErrorAggregate } from "../../../effect/host-errors";
import {
  SETTINGS_CONFIG_ERRORS,
  type ReportedRunnerSettingsValues,
  type ServerConfig,
  type SettingsConfigError,
} from "../../../ports/settings-config-port";
import { TASK_STORE_ERRORS } from "../../../ports/task-repository-ports";
import { runnerCaller } from "../link-caller";

// The runner store ports of the server. Each method calls one operation of the runner, which runs
// it on its own runner store.

// The operation input is strict, so it takes only the fields of the record.
const checkoutInput = ({ workspaceId, repoPath, worktreeBasePath }: WorkspaceCheckoutRecord) => ({
  workspaceId,
  repoPath,
  worktreeBasePath,
});

/** The runtime kinds patch of a settings save, as the input of a runner operation. */
export const agentRuntimesInput = (patch: AgentRuntimesPatch | undefined) =>
  // SAFETY: the settings save parsed this patch with the same schema. The patch type only names
  // the fields of each runtime kind, where the schema input keeps them unknown.
  patch as RunnerOperationInput<"runtimeProfiles.planPatch">["agentRuntimesPatch"];

export const createRemoteWorkspaceCheckouts = (runner: RunnerPort): WorkspaceCheckoutsPort => {
  const call = runnerCaller(runner, SETTINGS_CONFIG_ERRORS);
  return {
    read: (workspaceId) => call("checkouts.read", { workspaceId }),
    findByRepoPath: (repoPath) => call("checkouts.findByRepoPath", { repoPath }),
    create: (checkout) => call("checkouts.create", { checkout: checkoutInput(checkout) }),
    forget: (workspaceId) => call("checkouts.forget", { workspaceId }).pipe(Effect.asVoid),
    readTrust: (workspaceId) => call("checkouts.readTrust", { workspaceId }),
    updateTrust: (workspaceId, change, expectedRepoPath) =>
      call("checkouts.updateTrust", { workspaceId, change, expectedRepoPath }).pipe(Effect.asVoid),
    readPendingRemovalWorktree: (workspaceId) =>
      call("checkouts.readPendingRemovalWorktree", { workspaceId }),
    setPendingRemovalWorktree: (workspaceId, worktreePath) =>
      call("checkouts.setPendingRemovalWorktree", { workspaceId, worktreePath }).pipe(
        Effect.asVoid,
      ),
  };
};

/**
 * The settings of the runner: the read of its values, for a view that shows them, the commit of the
 * runner part of a settings save, and the push of the saved settings that it uses.
 */
export const createRemoteRunnerSettings = (runner: RunnerPort) => {
  const call = runnerCaller(runner, SETTINGS_CONFIG_ERRORS);
  const readValues = (): Effect.Effect<ReportedRunnerSettingsValues, SettingsConfigError> =>
    call("runnerSettings.readValues", {}).pipe(
      Effect.map((values) => ({
        runnerId: values.runnerId,
        checkouts: new Map(
          values.checkouts.map(({ workspaceId, ...checkout }) => [workspaceId, checkout]),
        ),
        runtimes: new Map(
          values.runtimes.map(({ runtimeKind, enabled, executablePath }) => [
            runtimeKind,
            { enabled, executablePath },
          ]),
        ),
      })),
    );
  const commitReviewed = ({ profileEdit, defaults, checkouts }: ReviewedRunnerSettingsCommit) =>
    call("runnerSettings.commitReviewed", {
      profileEdit: profileEdit && {
        patch: profileEdit.patch,
        agentRuntimesPatch: agentRuntimesInput(profileEdit.agentRuntimesPatch),
        createdProfileIds: profileEdit.createdProfileIds,
        reviewedProfiles: profileEdit.reviewedProfiles,
      },
      defaults: { ...defaults },
      checkouts: checkouts.map((item) => ({
        ...checkoutInput(item),
        expectedRepoPath: item.expectedRepoPath,
        overrides: item.overrides,
      })),
    });
  return {
    readValues,
    commitReviewed,
    /**
     * Sends the saved settings that the runner uses after a settings commit. The runner also reads
     * its own runtime machine settings again.
     */
    applyRunnerSettings: (
      config: Pick<ServerConfig, "chat">,
    ): Effect.Effect<void, HostOperationErrorAggregate> =>
      runnerCaller(runner, [])("runnerSettings.apply", {
        autoResumeAfterUsageLimits: config.chat.autoResumeAfterUsageLimits,
        composerPredictions: config.chat.composerPredictions,
      }).pipe(Effect.asVoid),
  };
};

export const createRemoteTaskBranchClaims = (runner: RunnerPort): TaskBranchClaimsPort => {
  const call = runnerCaller(runner, TASK_STORE_ERRORS);
  return {
    claimUnderPrefix: ({ workspaceId, repoPath, taskIds, branchPrefix }) =>
      call("branchClaims.claimUnderPrefix", {
        workspaceId,
        repoPath,
        taskIds,
        branchPrefix,
      }).pipe(Effect.asVoid),
    forgetTasks: ({ workspaceId, taskIds }) =>
      call("branchClaims.forgetTasks", { workspaceId, taskIds }).pipe(Effect.asVoid),
    list: (input) => call("branchClaims.list", input),
  };
};
