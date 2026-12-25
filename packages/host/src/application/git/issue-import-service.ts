import { TASK_OPEN_STATE } from "@openducktor/contracts";
import type {
  IssueItemsImportInput,
  IssueItemsImportResult,
  IssueItemsListInput,
  IssueItemGetInput,
  IssueImageGetInput,
  SourceIssueReference,
  SourceIssue,
  WorkspaceRef,
} from "@openducktor/contracts";
import type { GitProviderWorkspace } from "../../ports/git-provider-workspace";
import { gitProviderWorkspaceOf } from "./git-provider-workspace";
import type { TaskWorkflowResolver, WorkspaceWorkflowPort } from "../../ports/task-workflow-port";
import { assignmentOf } from "../tasks/task-workflows";
import { requireWorkflowIssueType } from "../tasks/support/task-workflow-events";
import { Effect } from "effect";
import { z } from "zod";
import {
  errorMessage,
  type HostOperationErrorAggregate,
  HostOperationError,
  HostValidationError,
} from "../../effect/host-errors";
import { readTogether, type TogetherReads } from "../../effect/read-together";
import type { IssueImportStorePort } from "../../ports/issue-import-store-port";
import type { IssueReaderPort } from "../../ports/git-provider-port";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-service";
import type { GitProviderResolver } from "./git-provider-resolver";
import type { TaskSyncService } from "../tasks/sync/task-sync-service";

const cursorSchema = z
  .object({
    providerId: z.string(),
    scope: z.string(),
    search: z.string(),
    page: z.number().int(),
    snapshot: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
type Cursor = z.infer<typeof cursorSchema>;

const readCursor = (
  value: string | undefined,
  providerId: string,
  scope: string,
  search: string,
): Pick<Cursor, "page" | "snapshot"> => {
  if (!value) return { page: 1 };
  try {
    const parsed = cursorSchema.safeParse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
    );
    const cursor = parsed.success ? parsed.data : null;
    if (
      cursor?.providerId === providerId &&
      cursor.scope === scope &&
      cursor.search === search &&
      Number.isSafeInteger(cursor.page) &&
      cursor.page > 1 &&
      cursor.page <= (providerId === "github" ? 50 : 1_000) &&
      (providerId !== "azure_devops" || Boolean(cursor.snapshot))
    )
      return { page: cursor.page, snapshot: cursor.snapshot };
  } catch {
    /* Invalid cursors have the same user action. */
  }
  throw new HostValidationError({
    field: "cursor",
    message:
      "This Issue page is no longer valid for the current repository or search. Start from the first page.",
  });
};

/** The items of one import that the provider reads at the same time. */
const ITEM_READS_TOGETHER = 6;

const nextCursor = (cursor: Cursor): string =>
  Buffer.from(JSON.stringify(cursor)).toString("base64url");

const githubImageRepoConfig = (
  repoConfig: GitProviderWorkspace,
  source: SourceIssueReference,
): Effect.Effect<GitProviderWorkspace, HostValidationError> => {
  const issueUrl = URL.canParse(source.url) ? new URL(source.url) : null;
  const parts = issueUrl?.pathname.split("/").filter(Boolean);
  const scopeParts = source.scope.toLowerCase().split("/");
  const stableScopeMatches =
    scopeParts.length === 3 &&
    scopeParts[0] === issueUrl?.host.toLowerCase() &&
    scopeParts[1] === "@repository" &&
    /^[1-9]\d*$/u.test(scopeParts[2] ?? "");
  const owner = parts?.[0];
  const name = parts?.[1];
  if (
    source.providerId !== "github" ||
    issueUrl?.protocol !== "https:" ||
    issueUrl.search !== "" ||
    issueUrl.hash !== "" ||
    !owner ||
    !name ||
    parts?.length !== 4 ||
    parts[2] !== "issues" ||
    parts[3] !== source.sourceId ||
    (source.scope.toLowerCase() !== `${issueUrl.host}/${owner}/${name}`.toLowerCase() &&
      !stableScopeMatches)
  ) {
    return Effect.fail(
      new HostValidationError({
        field: "taskId",
        message: "This Task has no valid GitHub Issue source for its images.",
      }),
    );
  }
  return Effect.succeed({
    ...repoConfig,
    git: {
      ...repoConfig.git,
      provider: {
        id: "github",
        enabled: true,
        autoDetected: false,
        repository: { host: issueUrl.host, owner, name },
      },
    },
  });
};

export const createIssueImportService = ({
  resolver,
  store,
  taskWorkflows,
  workspaceWorkflows,
  workspaceSettingsService,
  publishTaskCreated,
  runStatusMutation,
}: {
  resolver: GitProviderResolver;
  store: IssueImportStorePort;
  taskWorkflows: TaskWorkflowResolver;
  workspaceWorkflows: Pick<WorkspaceWorkflowPort, "newTaskWorkflow">;
  runStatusMutation: TaskSyncService["runStatusMutation"];
  workspaceSettingsService: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
  publishTaskCreated: (
    workspace: WorkspaceRef,
    task: import("@openducktor/contracts").TaskEventTaskSnapshot,
  ) => Effect.Effect<void, HostOperationErrorAggregate>;
}) => {
  const resolveReader = (workspace: WorkspaceRef) =>
    Effect.gen(function* () {
      const repoConfig = yield* gitProviderWorkspaceOf(
        yield* workspaceSettingsService.getLocalRepoConfig(workspace),
      );
      const provider = yield* resolver.resolve(repoConfig);
      const reader = yield* provider.issues();
      return {
        repoConfig,
        reader,
        searchSupported: provider.getDescriptor().capabilities.issueAccess === "search",
      };
    });

  const resolve = (workspace: WorkspaceRef) =>
    Effect.gen(function* () {
      const resolved = yield* resolveReader(workspace);
      const scope = yield* resolved.reader.scope(resolved.repoConfig);
      return { ...resolved, scope };
    });

  const reconcileSourceScopes = (
    workspace: WorkspaceRef,
    repoConfig: GitProviderWorkspace,
    reader: IssueReaderPort,
    scope: string,
    sourceIds: string[],
  ) =>
    Effect.gen(function* () {
      if (reader.providerId !== "github" || sourceIds.length === 0) return;
      const oldScopes = yield* store.findSourceScopes({
        workspaceId: workspace.workspaceId,
        providerId: reader.providerId,
        scope,
        sourceIds,
      });
      if (oldScopes.length === 0) return;
      if (!reader.resolveLegacyScope) {
        return yield* new HostOperationError({
          operation: "github.issues.reconcileSourceScopes",
          message: "GitHub Issue links cannot be checked. Update OpenDucktor and retry.",
        });
      }
      for (const oldScope of oldScopes) {
        if ((yield* reader.resolveLegacyScope(repoConfig, oldScope)) !== scope) continue;
        yield* store.replaceSourceScope({
          workspaceId: workspace.workspaceId,
          providerId: reader.providerId,
          oldScope,
          scope,
          sourceIds,
        });
      }
    });

  return {
    getImage(input: IssueImageGetInput) {
      return Effect.gen(function* () {
        let repoConfig: GitProviderWorkspace;
        let sourceId: string;
        let reader: IssueReaderPort;
        let savedDescription: string | undefined;
        if ("taskId" in input) {
          const currentConfig = yield* gitProviderWorkspaceOf(
            yield* workspaceSettingsService.getLocalRepoConfig(input),
          );
          const source = yield* store.getSourceIssue({
            workspaceId: input.workspaceId,
            taskId: input.taskId,
          });
          if (!source) {
            return yield* new HostValidationError({
              field: "taskId",
              message: "This Task has no source Issue. Refresh the Task and try again.",
            });
          }
          // A GitHub source names its repository. A GitLab source must match the current project.
          repoConfig =
            source.providerId === "gitlab"
              ? currentConfig
              : yield* githubImageRepoConfig(currentConfig, source);
          sourceId = source.sourceId;
          savedDescription = source.description ?? "";
          const provider = yield* resolver.resolve(repoConfig);
          reader = yield* provider.issues();
          if (
            source.providerId === "gitlab" &&
            (reader.providerId !== "gitlab" || (yield* reader.scope(repoConfig)) !== source.scope)
          ) {
            return yield* new HostValidationError({
              field: "taskId",
              message:
                "This Task comes from a GitLab project that the repository no longer uses. Restore the GitLab project in the repository Git settings to show its images.",
            });
          }
        } else {
          const resolved = yield* resolveReader(input);
          repoConfig = resolved.repoConfig;
          reader = resolved.reader;
          sourceId = input.sourceId;
        }
        if (!reader.readImage) {
          return yield* new HostValidationError({
            field: "provider",
            message: "This Git provider does not support private Issue images.",
          });
        }
        return yield* reader.readImage({
          repoConfig,
          sourceId,
          url: input.url,
          savedDescription,
        });
      });
    },
    get(input: IssueItemGetInput) {
      return Effect.gen(function* () {
        const { repoConfig, reader, scope } = yield* resolve(input);
        const item = yield* reader.get({ repoConfig, scope, sourceId: input.sourceId });
        if (
          item.sourceId !== input.sourceId ||
          item.scope !== scope ||
          item.providerId !== reader.providerId
        ) {
          return yield* new HostValidationError({
            field: "sourceId",
            message: "The source item is outside the configured repository. Refresh the list.",
          });
        }
        yield* reconcileSourceScopes(input, repoConfig, reader, scope, [input.sourceId]);
        const linked = yield* store.findLinkedTaskIds({
          workspaceId: input.workspaceId,
          providerId: reader.providerId,
          scope,
          sourceIds: [input.sourceId],
        });
        return linked[input.sourceId] ? { ...item, linkedTaskId: linked[input.sourceId] } : item;
      });
    },
    list(input: IssueItemsListInput) {
      return Effect.gen(function* () {
        const { repoConfig, reader, scope, searchSupported } = yield* resolve(input);
        const search = input.search.trim();
        if (search && !searchSupported) {
          return yield* new HostValidationError({
            field: "search",
            message: "This Git provider does not support Issue search. Clear the search and retry.",
          });
        }
        const cursor = yield* Effect.try({
          try: () => readCursor(input.cursor, reader.providerId, scope, search),
          catch: (cause) =>
            cause instanceof HostValidationError
              ? cause
              : new HostValidationError({ field: "cursor", message: String(cause) }),
        });
        const readerInput: Parameters<IssueReaderPort["list"]>[0] = {
          repoConfig,
          scope,
          search,
          page: cursor.page,
        };
        if (cursor.snapshot) readerInput.snapshot = cursor.snapshot;
        const result = yield* reader.list(readerInput);
        if (
          result.items.some((item) => item.scope !== scope || item.providerId !== reader.providerId)
        ) {
          return yield* new HostValidationError({
            field: "provider",
            message:
              "The provider returned an Issue outside this repository. Check the provider settings and retry.",
          });
        }
        yield* reconcileSourceScopes(
          input,
          repoConfig,
          reader,
          scope,
          result.items.map((item) => item.sourceId),
        );
        const linked = yield* store.findLinkedTaskIds({
          workspaceId: input.workspaceId,
          providerId: reader.providerId,
          scope,
          sourceIds: result.items.map((item) => item.sourceId),
        });
        const items: SourceIssue[] = result.items.map((item) =>
          linked[item.sourceId] ? { ...item, linkedTaskId: linked[item.sourceId] } : item,
        );
        return {
          items,
          nextCursor: result.nextPage
            ? nextCursor({
                providerId: reader.providerId,
                scope,
                search,
                page: result.nextPage,
                snapshot: result.snapshot,
              })
            : undefined,
          searchSupported,
          incompleteResults: result.incompleteResults ?? false,
        };
      });
    },
    import(input: IssueItemsImportInput) {
      return Effect.gen(function* () {
        const { repoConfig, reader, scope } = yield* resolve(input);
        const preparedGet = yield* Effect.result(reader.prepareGet(repoConfig, scope));
        const seen = new Set<string>();
        const results: IssueItemsImportResult["results"] = [];
        const readItem = (sourceId: string) =>
          preparedGet._tag === "Success"
            ? preparedGet.success(sourceId)
            : Effect.fail(preparedGet.failure);
        let reads: TogetherReads<
          string,
          SourceIssue,
          Effect.Error<ReturnType<typeof readItem>>
        > = new Map();
        for (const [index, review] of input.items.entries()) {
          // The tasks of a group are created before the next group is read.
          if (index % ITEM_READS_TOGETHER === 0) {
            const group = input.items.slice(index, index + ITEM_READS_TOGETHER);
            reads = yield* readTogether(
              group.map(({ sourceId }) => sourceId).filter((sourceId) => !seen.has(sourceId)),
              readItem,
            );
          }
          const read = reads.get(review.sourceId);
          if (seen.has(review.sourceId) || read === undefined) {
            results.push({
              sourceId: review.sourceId,
              outcome: "failed",
              reason: "This source item appears twice in the import request.",
            });
            continue;
          }
          seen.add(review.sourceId);
          const outcome = yield* Effect.result(
            Effect.gen(function* () {
              const source = yield* read;
              if (
                source.sourceId !== review.sourceId ||
                source.providerId !== reader.providerId ||
                source.scope !== scope
              ) {
                return yield* new HostValidationError({
                  field: "sourceId",
                  message:
                    "The source item is outside the configured repository. Refresh the list.",
                });
              }
              if (source.revision !== review.revision) {
                return yield* new HostValidationError({
                  field: "revision",
                  message:
                    "The source item changed since review. Refresh it and review the new content.",
                });
              }
              yield* reconcileSourceScopes(input, repoConfig, reader, scope, [review.sourceId]);
              return yield* runStatusMutation(
                input,
                "create-task",
                Effect.gen(function* () {
                  // An import follows the default workflow of the repository.
                  const workflow = yield* workspaceWorkflows.newTaskWorkflow(input);
                  yield* requireWorkflowIssueType(workflow, review.issueType);
                  return yield* store.createImportedTask({
                    workspaceId: input.workspaceId,
                    sourceIssue: source,
                    workflow: assignmentOf(workflow),
                    status: TASK_OPEN_STATE,
                    task: {
                      title: source.title,
                      description: source.description,
                      issueType: review.issueType,
                      priority: review.priority,
                      labels: review.labels,
                    },
                  });
                }),
                ({ result }) =>
                  Effect.gen(function* () {
                    const created = yield* Effect.fromResult(result);
                    if (created.outcome === "duplicate") {
                      return {
                        outcome: "failed" as const,
                        taskId: created.taskId,
                        reason: `This source item is already linked to Task ${created.taskId}.`,
                      };
                    }
                    const {
                      workflowId: _workflowId,
                      workflowVersion: _workflowVersion,
                      ...task
                    } = created.task;
                    const workflow = taskWorkflows.forTask(created.task);
                    yield* publishTaskCreated(input, {
                      ...task,
                      workflow: {
                        id: workflow.definition.id,
                        revision: workflow.definition.revision,
                      },
                    });
                    return { outcome: "created" as const, taskId: created.task.id };
                  }),
              );
            }),
          );
          if (outcome._tag === "Success") {
            results.push({ sourceId: review.sourceId, ...outcome.success });
          } else {
            results.push({
              sourceId: review.sourceId,
              outcome: "failed",
              reason: errorMessage(outcome.failure),
            });
          }
        }
        return { results };
      });
    },
  };
};
