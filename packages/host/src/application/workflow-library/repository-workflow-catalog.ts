import {
  parseRepositoryWorkflowId,
  type CompiledWorkflowDefinition,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { BUILTIN_WORKFLOW_ID } from "@openducktor/workflows";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { RepositoryFilesPort } from "../../ports/repository-files-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { WorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import type {
  WorkflowSettingsOwners,
  WorkspaceWorkflowPort,
  WorkspaceWorkflowStore,
} from "../../ports/task-workflow-port";
import { readCheckoutTrust } from "../workspaces/shared-files-trust";
import { type OpenedCheckout, readSavedRepoConfig } from "../workspaces/shared-repo-settings-reads";
import {
  readRepositoryWorkflowFiles,
  type RepositoryWorkflowFiles,
  unreadableWorkflowFiles,
} from "./repository-workflow-files";

export type RepositoryWorkflowCatalogDependencies = {
  readonly settingsConfig: Pick<SettingsConfigPort, "readRepoConfig">;
  readonly runnerId: string;
  readonly checkouts: Pick<WorkspaceCheckoutsPort, "read" | "readTrust">;
  readonly repositoryFiles: RepositoryFilesPort;
};

/** The latest definition of each custom host workflow, from the owners of workflow settings. */
export const hostWorkflowDefinitions = ({
  latest,
}: Pick<WorkflowSettingsOwners, "latest">): CompiledWorkflowDefinition[] =>
  latest
    .filter(({ origin, reference }) => origin === undefined && reference.id !== BUILTIN_WORKFLOW_ID)
    .map(({ definition }) => definition);

/**
 * Reads the workflow files of a checkout with the checks of publication. The host workflows supply
 * the shared states that a file must match. A checkout that the host cannot open is unreadable.
 */
export const readCheckoutWorkflowFiles = (
  hostWorkflows: readonly CompiledWorkflowDefinition[],
  repositoryFiles: RepositoryFilesPort,
  checkout: OpenedCheckout,
  workspaceId: string,
): Effect.Effect<RepositoryWorkflowFiles> =>
  checkout._tag === "Failure"
    ? Effect.succeed(unreadableWorkflowFiles(checkout.failure))
    : readRepositoryWorkflowFiles({
        checkout: checkout.success,
        revisionOf: repositoryFiles.revisionOf,
        workspaceId,
        hostWorkflows,
      });

/**
 * Adds the trusted workflow files of each checkout to its workflow choices. A context read and a
 * task create read the current files, so a Git update reaches the next new task. Each read stores
 * changed content as a new version; tasks keep the version that they got.
 */
export const withRepositoryWorkflows = (
  store: WorkspaceWorkflowStore,
  { settingsConfig, runnerId, checkouts, repositoryFiles }: RepositoryWorkflowCatalogDependencies,
): WorkspaceWorkflowPort => {
  /** The workflow files of a trusted checkout, or null for a checkout that is not trusted. */
  const trustedFiles = (scope: WorkspaceRef) =>
    Effect.gen(function* () {
      const config = yield* readSavedRepoConfig({ settingsConfig, runnerId, checkouts }, scope);
      if (!config.checkout || !(yield* readCheckoutTrust(checkouts, config))) return null;
      return yield* readCheckoutWorkflowFiles(
        yield* store.hostWorkflows(),
        repositoryFiles,
        yield* repositoryFiles.openCheckout(config.checkout.repoPath).pipe(Effect.result),
        scope.workspaceId,
      );
    });

  return {
    context: (scope) =>
      Effect.gen(function* () {
        const files = yield* trustedFiles(scope);
        const admitted = yield* store.admit(scope, files?.bundles ?? []);
        return yield* store.context(scope, admitted);
      }),
    newTaskWorkflow: (scope, workflowId) =>
      Effect.gen(function* () {
        const parts = workflowId === undefined ? null : parseRepositoryWorkflowId(workflowId);
        if (parts === null) return yield* store.newTaskWorkflow(scope, workflowId);
        const unavailable = (reason: string) =>
          new HostValidationError({
            field: "workflowId",
            message: `Repository workflow "${parts.authoredWorkflowId}" is not available for new tasks: ${reason}`,
            details: { workspaceId: scope.workspaceId, workflowId },
          });
        if (parts.workspaceId !== scope.workspaceId)
          return yield* unavailable("it belongs to another repository.");
        const files = yield* trustedFiles(scope);
        if (!files)
          return yield* unavailable(
            "this checkout is not trusted. Review and trust its shared files in Repository Settings.",
          );
        const { bundles, reviews } = files;
        const bundle = bundles.find((candidate) => candidate.workflowId === workflowId);
        if (!bundle) {
          const problems = reviews.flatMap((review) =>
            review.state === "valid" ? [] : [review.problem.message],
          );
          return yield* unavailable(
            problems.length > 0
              ? `${problems.join(" ")} Fix the workflow file, then try again.`
              : "its file is no longer in the repository. Choose another workflow.",
          );
        }
        const [workflow] = yield* store.admit(scope, [bundle]);
        return workflow!;
      }),
    catalog: store.catalog,
    settingsOwners: store.settingsOwners,
    sessionTaskWorkflow: store.sessionTaskWorkflow,
  };
};
