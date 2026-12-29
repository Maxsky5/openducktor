import { loadTaskSessions } from "../support/task-sessions";
import { Effect } from "effect";
import { enrichTask, enrichTasks } from "../support/task-workflow-helpers";
import type { CreateTaskServiceInput, TaskService } from "../task-service";
import { resolveRuntimeOwnershipScopeInCatalog } from "../../workspaces/workspace-session-import-owners";
import { requireCheckout } from "../../../domain/workspace-checkout";
import type { ListTasksInput } from "../task-inputs";

export const createTaskQueryUseCases = ({
  taskStore,
  taskWorkflows,
  settingsConfig,
  workspaceSettingsService,
  checkoutReads,
  isPlacementActive,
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
  | "agentSessionUpdateModel"
  | "agentSessionsListForTasks"
  | "agentSessionUpsert"
> => {
  const listTasks = (input: ListTasksInput) =>
    Effect.gen(function* () {
      const cards = enrichTasks(taskWorkflows, yield* taskStore.listTasks(input));
      for (const card of cards) {
        if (!card.pendingRunnerId) continue;
        const active = yield* isPlacementActive({
          workspaceId: input.workspaceId,
          taskId: card.id,
        });
        if (!active) card.startUnconfirmed = true;
      }
      return cards;
    });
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
    listTasks,

    listKanbanTasks(input) {
      return Effect.gen(function* () {
        // The board settings belong to the server, so the read needs no runner operation.
        const settings = yield* settingsConfig.readGlobalConfig();
        return yield* listTasks({
          ...input,
          doneVisibleDays: settings.kanban.doneVisibleDays,
        });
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
        // The three reads run together. Their failures keep the order of the checks: the
        // workspace, the session folder, the checkout, and then the catalog.
        const [workspaceRead, directoryCheck, catalogRead] = yield* Effect.all(
          [
            workspaceSettingsService.getLocalRepoConfig(input),
            // The runner checks the folder against the checkout and the worktree roots in one call.
            checkoutReads.validateTaskSessionDirectory({
              workspaceId: input.workspaceId,
              workingDirectory: session.workingDirectory,
            }),
            workspaceSettingsService.getWorkspaceCatalog(),
          ],
          { concurrency: "unbounded", mode: "result" },
        );
        const workspace = yield* Effect.fromResult(workspaceRead);
        yield* Effect.fromResult(directoryCheck);
        const { repoPath } = yield* requireCheckout(workspace);
        const ownershipScope = yield* resolveRuntimeOwnershipScopeInCatalog(
          checkoutReads,
          yield* Effect.fromResult(catalogRead),
          { runnerId: session.runnerId, workspaceId: workspace.workspaceId, repoPath },
        );
        yield* taskStore.upsertAgentSession({
          workspaceId: input.workspaceId,
          taskId,
          session,
          ownershipScope,
        });
        return true;
      });
    },

    agentSessionUpdateModel(input) {
      return taskStore.updateAgentSessionModel(input);
    },
  };
};
