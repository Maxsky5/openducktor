import { selectedRunnerId } from "../../ports/runner-registry-port";
import {
  SHARED_SETTINGS_FILE_PATH,
  SHARED_WORKFLOWS_DIRECTORY,
  formatSharedSettingsFile,
  sharedFileEntries,
  sharedWorkflowFilePath,
  sharedWorkflowFilePathSchema,
  sharedRepoSettingsValuesSchema,
  type RepoSharedSettingsReview,
  type SharedFileSaveResult,
  type SharedRepoSettingsFile,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { Effect, Result } from "effect";
import { settingEntryText } from "../../config/setting-entry-text";
import { HostValidationError } from "../../effect/host-errors";
import type {
  CheckoutFiles,
  RepositoryFileError,
  RepositoryFilesPort,
} from "../../ports/repository-files-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskBranchClaimsPort } from "../../ports/task-branch-claims-port";
import type { WorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { WorkspaceWorkflowPort } from "../../ports/task-workflow-port";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import type { WorkflowLibraryService } from "../workflow-library/workflow-library-service";
import {
  hostWorkflowDefinitions,
  readCheckoutWorkflowFiles,
} from "../workflow-library/repository-workflow-catalog";
import { checkoutReviewRevision } from "./checkout-review";
import { readCheckoutSharedSettings, readSavedCheckout } from "./shared-repo-settings-reads";
import { commandsDigestOf } from "./shared-commands";
import { readCheckoutTrust, sharedFilesTrustOf } from "./shared-files-trust";
import { resolveSharedRepoSettings } from "./shared-repo-settings-resolver";
import type { WorkspaceSettingsService } from "./workspace-settings-model";

export type SharedRepoFilesServiceDependencies = {
  readonly settingsConfig: Pick<SettingsConfigPort, "readRepoConfig">;
  /** The path text that joins a checkout folder and a repository file for a shown path. */
  readonly pathText: Pick<FilesystemPort, "join">;
  /** The checkouts of the runner, which keep the folder and the trust of each checkout. */
  readonly checkouts: Pick<WorkspaceCheckoutsPort, "read" | "readTrust">;
  /** Writes the trust through the serialized workspace settings writes. */
  readonly settings: Pick<WorkspaceSettingsService, "changeSharedFilesTrust">;
  readonly workflows: Pick<WorkspaceWorkflowPort, "settingsOwners">;
  readonly repositoryFiles: RepositoryFilesPort;
  readonly exportLatestVersion: WorkflowLibraryService["exportLatestVersion"];
  readonly exportPublishedVersions: WorkflowLibraryService["exportPublishedVersions"];
  /** Tells clients to read the workflow choices again. */
  readonly publishLibraryChanged: () => void;
  readonly taskStore: Pick<TaskStorePort, "listTaskIds">;
  readonly branchClaims: Pick<TaskBranchClaimsPort, "claimUnderPrefix">;
};

/** A failed repository file operation, with its fix. */
const fileProblem = (error: RepositoryFileError, field: string = error.path) =>
  new HostValidationError({ field, message: `${error.message} ${error.nextAction}` });

const stale = (path: string, retry: string) =>
  new HostValidationError({
    field: "expectedRevision",
    message: `${path} changed after you opened it. Review the latest file, then ${retry}.`,
  });

/** The file of a workflow. Its name follows the rule of the listing, so the review shows it. */
const workflowFilePath = (workflowId: string) => {
  const relativePath = sharedWorkflowFilePath(workflowId);
  return /[:*?"<>|]/u.test(workflowId) ||
    !sharedWorkflowFilePathSchema.safeParse(relativePath).success
    ? Effect.fail(
        new HostValidationError({
          field: "workflowId",
          message: `The workflow ID "${workflowId}" cannot be a file name. Duplicate the workflow, publish the copy, then save the copy.`,
        }),
      )
    : Effect.succeed(relativePath);
};

/**
 * The shared files of a checkout: the review that Repository Settings shows, the shared settings
 * save, the trust decision, and the save and removal of a workflow file.
 */
export const createSharedRepoFilesService = ({
  settingsConfig,
  pathText,
  settings,
  workflows,
  repositoryFiles,
  exportLatestVersion,
  exportPublishedVersions,
  publishLibraryChanged,
  taskStore,
  branchClaims,
  checkouts,
}: SharedRepoFilesServiceDependencies) => {
  /** The saved settings of the workspace with the folder of its checkout. */
  const readScoped = (scope: WorkspaceRef) =>
    selectedRunnerId.pipe(
      Effect.flatMap((runnerId) =>
        readSavedCheckout({ settingsConfig, runnerId, checkouts }, scope),
      ),
      Effect.flatMap(({ config, machine }) =>
        requireCheckout(config).pipe(
          Effect.map((checkout) => ({
            ...config,
            machine,
            runnerId: checkout.runnerId,
            repoPath: checkout.repoPath,
          })),
        ),
      ),
    );
  type CheckoutConfig = Effect.Success<ReturnType<typeof readScoped>>;

  const openCheckout = (config: CheckoutConfig) =>
    repositoryFiles
      .openCheckout(config.repoPath)
      .pipe(Effect.mapError((error) => fileProblem(error, "repoPath")));

  /** Writes a file when it still has `expectedRevision`. */
  const publish = (checkout: CheckoutFiles, input: Parameters<CheckoutFiles["publishFile"]>[0]) =>
    checkout.publishFile(input).pipe(
      Effect.catchTag("RepositoryFileConflictError", ({ path }) =>
        Effect.fail(stale(path, "apply your edits again")),
      ),
      Effect.catchTag("RepositoryFileError", (error) => Effect.fail(fileProblem(error))),
    );

  const reviewOf = (config: CheckoutConfig) =>
    Effect.gen(function* () {
      const source = yield* workflows.settingsOwners();
      const checkout = yield* repositoryFiles.openCheckout(config.repoPath).pipe(Effect.result);
      const [file, { reviews }, checkoutTrust] = yield* Effect.all(
        [
          readCheckoutSharedSettings(repositoryFiles.revisionOf, checkout),
          readCheckoutWorkflowFiles(
            hostWorkflowDefinitions(source),
            repositoryFiles,
            checkout,
            config.workspaceId,
          ),
          readCheckoutTrust(checkouts, config),
        ],
        { concurrency: "unbounded" },
      );
      const trust =
        !checkoutTrust && config.machine?.trustDeclined
          ? "declined"
          : sharedFilesTrustOf(checkoutTrust, file);
      // The review and the operations share one owner rule, so the review shows what applies.
      const resolution = resolveSharedRepoSettings(
        config,
        file,
        trust,
        {
          source,
          workflows: reviews,
        },
        config.machine ?? {},
      );
      // The schema keeps the shared fields of the effective config and drops the others.
      const effective = sharedRepoSettingsValuesSchema.strip().parse(resolution.config);
      const reviewRevision = checkoutReviewRevision(
        repositoryFiles.revisionOf,
        file.state,
        reviews,
      );
      return {
        workspaceId: config.workspaceId,
        runnerId: config.runnerId,
        repoPath: config.repoPath,
        settingsPath: pathText.join(config.repoPath, SHARED_SETTINGS_FILE_PATH),
        workflowsPath: pathText.join(config.repoPath, SHARED_WORKFLOWS_DIRECTORY),
        trust,
        overrides: config.machine?.overrides ?? {},
        local: config.machine?.local ?? {},
        reviewRevision,
        settings: file.state,
        commands: file.commands,
        workflows: [...reviews],
        effective,
        sources: [...resolution.sources],
        blocked: resolution.blocked
          ? { names: [...resolution.blocked.names], problem: resolution.blocked.problem }
          : null,
        inactive: [...resolution.inactive],
      } satisfies RepoSharedSettingsReview;
    });

  const review = (scope: WorkspaceRef) => readScoped(scope).pipe(Effect.flatMap(reviewOf));

  const saveSettings = (input: {
    readonly scope: WorkspaceRef;
    readonly expectedRevision: string;
    readonly file: SharedRepoSettingsFile;
  }) =>
    Effect.gen(function* () {
      const config = yield* readScoped(input.scope);
      const [foreign] = sharedFileEntries(config.workspaceId, input.file).foreign;
      if (foreign)
        return yield* new HostValidationError({
          field: `file.${foreign.field}`,
          message: `${SHARED_SETTINGS_FILE_PATH} of ${config.workspaceName} cannot hold ${settingEntryText(foreign.name, foreign.entry, yield* workflows.settingsOwners())}, because it belongs to a repository workflow of another workspace. Set it in the Repository settings of that workspace.`,
        });
      const checkout = yield* openCheckout(config);
      const trust = yield* readCheckoutTrust(checkouts, config);
      // Commands that changed outside OpenDucktor stay unreviewed, also in a merged draft.
      const trustsCommands =
        trust !== null &&
        sharedFilesTrustOf(
          trust,
          yield* readCheckoutSharedSettings(repositoryFiles.revisionOf, Result.succeed(checkout)),
        ) === "trusted";
      const { revision } = yield* publish(checkout, {
        relativePath: SHARED_SETTINGS_FILE_PATH,
        expectedRevision: input.expectedRevision,
        text: formatSharedSettingsFile(input.file),
      });
      // The user wrote these commands, so a trusted checkout trusts them.
      if (trustsCommands)
        yield* settings.changeSharedFilesTrust(
          input.scope,
          {
            kind: "saved_commands",
            commandsDigest: commandsDigestOf(repositoryFiles.revisionOf, input.file),
          },
          config.repoPath,
        );
      const result: SharedFileSaveResult = {
        path: pathText.join(config.repoPath, SHARED_SETTINGS_FILE_PATH),
        revision,
      };
      return result;
    });

  const setTrust = (input: {
    readonly scope: WorkspaceRef;
    readonly expectedRepoPath: string;
    readonly decision:
      | {
          readonly kind: "trust";
          readonly reviewRevision: string;
          readonly commandsDigest: string | null;
        }
      | { readonly kind: "revoke" | "decline" };
  }) =>
    Effect.gen(function* () {
      const config = yield* readScoped(input.scope);
      if (input.expectedRepoPath !== config.repoPath)
        return yield* stale(input.expectedRepoPath, "review the current checkout");
      if (input.decision.kind === "trust") {
        const current = yield* reviewOf(config);
        if (
          current.settings.state === "unreadable" ||
          current.workflows.some((review) => review.state === "unreadable")
        )
          return yield* new HostValidationError({
            field: "reviewRevision",
            message:
              "Cannot read all shared files. Check their permissions and review the checkout again.",
          });
        if (current.commands.digest !== input.decision.commandsDigest)
          return yield* new HostValidationError({
            field: "commandsDigest",
            message:
              "The shared commands changed after you reviewed them. Open the repository under Runners again, review the commands, then trust them.",
          });
        if (current.reviewRevision !== input.decision.reviewRevision)
          return yield* new HostValidationError({
            field: "reviewRevision",
            message:
              "The shared files changed after you reviewed them. Review them again, then trust the checkout.",
          });
        // A trusted file can change the branch prefix, so the tasks claim their branches first.
        const taskIds = yield* taskStore.listTaskIds({ workspaceId: config.workspaceId });
        if (taskIds.length > 0)
          yield* branchClaims.claimUnderPrefix({
            workspaceId: config.workspaceId,
            repoPath: config.repoPath,
            taskIds,
            branchPrefix: config.branchPrefix,
          });
        yield* settings.changeSharedFilesTrust(
          input.scope,
          {
            kind: "trust",
            commandsDigest: current.commands.digest,
            reviewRevision: current.reviewRevision,
          },
          config.repoPath,
        );
      } else {
        yield* settings.changeSharedFilesTrust(input.scope, input.decision, config.repoPath);
      }
      publishLibraryChanged();
      return yield* review(input.scope);
    });

  const destinationOf = (scope: WorkspaceRef, workflowId: string) =>
    Effect.gen(function* () {
      const config = yield* readScoped(scope);
      const checkout = yield* openCheckout(config);
      const exported = yield* exportLatestVersion(workflowId);
      const relativePath = yield* workflowFilePath(workflowId);
      return { config, checkout, exported, relativePath };
    });

  const saveWorkflow = (input: {
    readonly scope: WorkspaceRef;
    readonly workflowId: string;
    readonly version: number;
    readonly destinationRevision: string;
  }) =>
    Effect.gen(function* () {
      const { config, checkout, exported, relativePath } = yield* destinationOf(
        input.scope,
        input.workflowId,
      );
      if (exported.version !== input.version)
        return yield* new HostValidationError({
          field: "version",
          message: `Workflow "${input.workflowId}" has a newer published version (${exported.version}). Review the save again.`,
        });
      const { revision } = yield* publish(checkout, {
        relativePath,
        expectedRevision: input.destinationRevision,
        text: exported.text,
      });
      publishLibraryChanged();
      return { path: pathText.join(config.repoPath, relativePath), revision };
    });

  /**
   * The revision of the file of each published version of a workflow, newest first: the revision
   * that a save of that version writes. A repository file with one of these revisions holds that
   * version, and a file with none was changed after its save.
   */
  const workflowVersionRevisions = (input: { readonly workflowId: string }) =>
    exportPublishedVersions(input.workflowId).pipe(
      Effect.map((files) =>
        files.map(({ version, text }) => ({ version, revision: repositoryFiles.revisionOf(text) })),
      ),
    );

  const removeWorkflow = (input: {
    readonly scope: WorkspaceRef;
    readonly path: string;
    readonly expectedRevision: string;
  }) =>
    Effect.gen(function* () {
      const config = yield* readScoped(input.scope);
      const checkout = yield* openCheckout(config);
      yield* checkout
        .removeFile({ relativePath: input.path, expectedRevision: input.expectedRevision })
        .pipe(
          Effect.catchTag("RepositoryFileConflictError", ({ path }) =>
            Effect.fail(stale(path, "remove it again")),
          ),
          Effect.catchTag("RepositoryFileError", (error) => Effect.fail(fileProblem(error))),
        );
      publishLibraryChanged();
    });

  return {
    review,
    saveSettings,
    setTrust,
    saveWorkflow,
    workflowVersionRevisions,
    removeWorkflow,
  };
};

export type SharedRepoFilesService = ReturnType<typeof createSharedRepoFilesService>;
