import { backgroundStep } from "../../operation-progress/background-operation-progress";
import { reportPartialTerminalCleanup } from "../../terminals/terminal-cleanup-progress";
import { Effect } from "effect";
import { HostDependencyError } from "../../../effect/host-errors";
import type { TaskStorePort } from "../../../ports/task-repository-ports";
import {
  type BrowserOwnerCleanupPort,
  closeOwnerBrowserTabs,
} from "../../browser/browser-owner-cleanup";
import type { TaskTerminalCleanupPort } from "../task-service";
import { type TaskCleanupProgressState } from "./task-cleanup-progress";
import type { TaskSessionRecords } from "./task-cleanup-roles";

export const runTaskRuntimeCleanup = ({
  progress,
  workspaceId,
  taskIds,
  terminalService,
}: {
  progress: TaskCleanupProgressState;
  workspaceId: string;
  taskIds: string[];
  terminalService: TaskTerminalCleanupPort;
}) =>
  Effect.gen(function* () {
    const terminalResult = yield* backgroundStep(
      { id: "terminals", label: "Stop task terminals" },
      terminalService
        .acquireTaskCleanup({ workspaceId, taskIds })
        .pipe(Effect.tapError(reportPartialTerminalCleanup)),
      ({ closedTerminalIds }) => closedTerminalIds.length > 0 && { details: closedTerminalIds },
    );
    if (terminalResult.closedTerminalIds.length > 0)
      progress.completedSteps.push(
        `terminated task terminals: ${terminalResult.closedTerminalIds.join(", ")}`,
      );
  });

/** Reads the agent sessions of each task, in task order. */
export const readTaskSessionRecords = (
  taskStore: Pick<TaskStorePort, "getTaskMetadata">,
  taskIds: readonly string[],
  workspaceId: string,
) =>
  Effect.forEach(taskIds, (taskId) =>
    taskStore.getTaskMetadata({ workspaceId, taskId }).pipe(
      Effect.map((metadata): TaskSessionRecords => ({
        taskId,
        sessions: metadata.agentSessions,
      })),
    ),
  );

/** Closes the browser tabs of the deleted tasks before the task store deletes them. */
export const runTaskBrowserTabCleanup = ({
  browserTabs,
  progress,
  taskIds,
  workspaceId,
}: {
  browserTabs: BrowserOwnerCleanupPort | undefined;
  progress: TaskCleanupProgressState;
  taskIds: readonly string[];
  workspaceId: string;
}) =>
  Effect.gen(function* () {
    if (!browserTabs) {
      return yield* new HostDependencyError({
        dependency: "BrowserService",
        operation: "task_delete",
        message: "The browser service is required for task_delete.",
      });
    }
    const closedTabs = yield* backgroundStep(
      { id: "browser-tabs", label: "Close task browser tabs" },
      closeOwnerBrowserTabs(
        browserTabs,
        taskIds.map((taskId) => ({ kind: "task", workspaceId, taskId })),
        "task_delete.browser_tabs",
      ),
      (closed) => closed && {},
    );
    if (closedTabs) progress.completedSteps.push("closed task browser tabs");
  });
