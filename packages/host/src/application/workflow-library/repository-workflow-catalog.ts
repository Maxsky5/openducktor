import { CurrentRunner, selectedRunnerId } from "../../ports/runner-registry-port";
import {
  parseRepositoryWorkflowId,
  type CompiledWorkflowDefinition,
  type WorkspaceRef,
  checkoutForRunner,
  SHARED_WORKFLOWS_DIRECTORY,
  SHARED_WORKFLOW_FILE_SUFFIX,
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
import { type OpenedCheckout, readSavedCheckout } from "../workspaces/shared-repo-settings-reads";
import {
  readRepositoryWorkflowFiles,
  type RepositoryWorkflowFiles,
  unreadableWorkflowFiles,
} from "./repository-workflow-files";

export type RepositoryWorkflowCatalogDependencies = {
  readonly settingsConfig: Pick<SettingsConfigPort, "readRepoConfig">;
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
 * What stops the workflow files of a checkout that is not trusted. A checkout without workflow
 * files has no issue, because there is nothing to trust.
 */
const untrustedWorkflowIssues = (checkout: OpenedCheckout): Effect.Effect<string[]> =>
  Effect.gen(function* () {
    const { listFiles } = yield* Effect.fromResult(checkout);
    const files = yield* listFiles(SHARED_WORKFLOWS_DIRECTORY, SHARED_WORKFLOW_FILE_SUFFIX);
    if (files.length === 0) return [];
    return [
      "Open Runners and trust the shared files of this repository before you use its workflows.",
    ];
  }).pipe(
    Effect.catchTag("RepositoryFileError", ({ message, nextAction }) =>
      Effect.succeed([`${message} ${nextAction}`]),
    ),
  );

/**
 * Adds the trusted workflow files of each checkout to its workflow choices. A context read and a
 * task create read the current files, so a Git update reaches the next new task. Each read stores
 * changed content as a new version; tasks keep the version that they got.
 */
export const withRepositoryWorkflows = (
  store: WorkspaceWorkflowStore,
  { settingsConfig, checkouts, repositoryFiles }: RepositoryWorkflowCatalogDependencies,
): WorkspaceWorkflowPort => {
  /** The checkout of the workspace on a runner and its trust, or null without a checkout there. */
  const openCheckout = (scope: WorkspaceRef, runnerId: string) =>
    Effect.gen(function* () {
      const { config } = yield* readSavedCheckout({ settingsConfig, runnerId, checkouts }, scope);
      const selected = checkoutForRunner(config);
      if (!selected) return null;
      return {
        trusted: (yield* readCheckoutTrust(checkouts, config)) !== null,
        checkout: yield* repositoryFiles.openCheckout(selected.repoPath).pipe(Effect.result),
      };
    });
  const workflowFiles = (scope: WorkspaceRef, checkout: OpenedCheckout) =>
    Effect.gen(function* () {
      return yield* readCheckoutWorkflowFiles(
        yield* store.hostWorkflows(),
        repositoryFiles,
        checkout,
        scope.workspaceId,
      );
    });

  return {
    context: (scope) =>
      Effect.gen(function* () {
        const runner = yield* CurrentRunner;
        if (!runner) return yield* store.context(scope, []);
        const { runnerId } = runner.authority;
        const opened = yield* openCheckout(scope, runnerId);
        if (!opened?.trusted) {
          const repositoryIssues = opened ? yield* untrustedWorkflowIssues(opened.checkout) : [];
          return {
            ...(yield* store.context(scope, [])),
            ...(repositoryIssues.length && { repositoryIssues }),
          };
        }
        const files = yield* workflowFiles(scope, opened.checkout);
        const repositoryIssues = files.reviews.flatMap((file) =>
          file.state === "valid" ? [] : [`${file.problem.message} ${file.problem.nextAction}`],
        );
        const admitted = files.bundles.length ? yield* store.admit(scope, files.bundles) : [];
        const context = yield* store.context(scope, admitted);
        return {
          ...context,
          ...(repositoryIssues.length && { repositoryIssues }),
          repositorySources: Object.fromEntries(
            files.bundles.map((bundle) => [
              bundle.workflowId,
              { runnerId, revision: repositoryFiles.revisionOf(bundle.text) },
            ]),
          ),
        };
      }),
    newTaskWorkflow: (scope, workflowId, source) =>
      Effect.gen(function* () {
        const parts = workflowId === undefined ? null : parseRepositoryWorkflowId(workflowId);
        if (parts === null) {
          if (source)
            return yield* new HostValidationError({
              field: "repositorySource",
              message: "Select a repository source only for a repository workflow.",
            });
          return yield* store.newTaskWorkflow(scope, workflowId);
        }
        const unavailable = (reason: string) =>
          new HostValidationError({
            field: "workflowId",
            message: `Repository workflow "${parts.authoredWorkflowId}" is not available for new tasks: ${reason}`,
            details: { workspaceId: scope.workspaceId, workflowId },
          });
        if (!source || (yield* selectedRunnerId) !== source.runnerId)
          return yield* unavailable("Choose the trusted runner that supplies this workflow.");
        if (parts.workspaceId !== scope.workspaceId)
          return yield* unavailable("it belongs to another repository.");
        const opened = yield* openCheckout(scope, source.runnerId);
        if (!opened?.trusted)
          return yield* unavailable(
            "this checkout is not trusted. Open Runners and trust its shared files.",
          );
        const { bundles, reviews } = yield* workflowFiles(scope, opened.checkout);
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
        if (repositoryFiles.revisionOf(bundle.text) !== source.revision)
          return yield* unavailable(
            "The workflow or its bundled roles changed. Review the current file before creating a task.",
          );
        const [workflow] = yield* store.admit(scope, [bundle]);
        return workflow!;
      }),
    catalog: store.catalog,
    settingsOwners: store.settingsOwners,
    sessionTaskWorkflow: store.sessionTaskWorkflow,
  };
};
