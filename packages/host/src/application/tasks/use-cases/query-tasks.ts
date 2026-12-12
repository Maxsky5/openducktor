import { loadTaskSessions } from "../support/task-sessions";
import { Effect } from "effect";
import { HostDependencyError } from "../../../effect/host-errors";
import { requireAgentSessionDependencies } from "../support/required-task-dependencies";
import { enrichTask, enrichTasks } from "../support/task-workflow-helpers";
import type { CreateTaskServiceInput, TaskService } from "../task-service";
import { resolveRuntimeOwnershipScopeInCatalog } from "../../workspaces/workspace-session-import-owners";
import { requireCheckout } from "../../../domain/workspace-checkout";

export const createTaskQueryUseCases = ({
  taskStore,
  taskWorkflows,
  settingsConfig,
  workspaceSettingsService,
  checkoutReads,
  runnerId,
}: CreateTaskServiceInput): Pick<
  TaskService,
  | "searchTasks"
  | "listTasks"
  | "findTask"
  | "listTaskReferences"
  | "listKanbanTasks"
  | "listTaskIds"
  | "getTaskMetadata"
  | "agentSessionsList"
  | "agentSessionDelete"
  | "agentSessionUpdateModel"
  | "agentSessionsListForTasks"
  | "agentSessionUpsert"
> => {
  return {
    findTask: (input) =>
      taskStore
        .findTask(input)
        .pipe(
          Effect.map((task) =>
            task === null ? null : enrichTask(taskWorkflows.forTask(task), task),
          ),
        ),
    listTaskReferences: (input) => taskStore.listTaskReferences(input),
    searchTasks: (input) =>
      taskStore
        .searchTasks(input)
        .pipe(
          Effect.map((result) => ({ ...result, tasks: enrichTasks(taskWorkflows, result.tasks) })),
        ),
    listTasks: (input) =>
      Effect.gen(function* () {
        const tasks = yield* taskStore.listTasks(input);
        return enrichTasks(taskWorkflows, tasks);
      }),

    listKanbanTasks(input) {
      return Effect.gen(function* () {
        if (!settingsConfig) {
          return yield* Effect.fail(
            new HostDependencyError({
              dependency: "settingsConfig",
              operation: "tasks_list",
              message: "Settings config port is required for tasks_list.",
            }),
          );
        }
        // The board settings belong to the server, so the read needs no runner operation.
        const settings = yield* settingsConfig.readGlobalConfig();
        const tasks = yield* taskStore.listTasks({
          ...input,
          doneVisibleDays: settings.kanban.doneVisibleDays,
        });

        return enrichTasks(taskWorkflows, tasks);
      });
    },

    listTaskIds(input) {
      return taskStore.listTaskIds(input);
    },

    getTaskMetadata(input) {
      return taskStore.getTaskMetadata(input);
    },

    agentSessionsList(input) {
      return loadTaskSessions(taskStore, input);
    },

    agentSessionsListForTasks(input) {
      return taskStore.listAgentSessionsForTasks(input);
    },

    agentSessionUpsert(input) {
      return Effect.gen(function* () {
        const { taskId, session } = input;
        const dependencies = requireAgentSessionDependencies(
          taskStore,
          settingsConfig,
          workspaceSettingsService,
        );

        // The three reads run together. Their failures keep the order of the checks: the
        // workspace, the session folder, the checkout, and then the catalog.
        const [workspaceRead, directoryCheck, catalogRead] = yield* Effect.all(
          [
            dependencies.workspaceSettingsService.getLocalRepoConfig(input),
            // The runner checks the folder against the checkout and the worktree roots in one call.
            checkoutReads.validateTaskSessionDirectory({
              workspaceId: input.workspaceId,
              workingDirectory: session.workingDirectory,
            }),
            dependencies.workspaceSettingsService.getWorkspaceCatalog(),
          ],
          { concurrency: "unbounded", mode: "result" },
        );
        const workspace = yield* Effect.fromResult(workspaceRead);
        yield* Effect.fromResult(directoryCheck);
        const { repoPath } = yield* requireCheckout(workspace);
        const ownershipScope = yield* resolveRuntimeOwnershipScopeInCatalog(
          checkoutReads,
          yield* Effect.fromResult(catalogRead),
          { workspaceId: workspace.workspaceId, repoPath },
        );
        yield* dependencies.upsertAgentSession({
          workspaceId: input.workspaceId,
          taskId,
          session,
          ownershipScope,
        });
        // The task runs on the runner of its first session. A task with a runner keeps it.
        yield* taskStore.assignTaskRunner({
          workspaceId: input.workspaceId,
          taskId,
          runnerId,
        });

        return true;
      });
    },

    agentSessionUpdateModel(input) {
      return taskStore.updateAgentSessionModel(input);
    },

    agentSessionDelete(input) {
      return taskStore.deleteAgentSession(input);
    },
  };
};
