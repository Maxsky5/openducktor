import type { TaskSyncTargets } from "../sync/task-sync-targets";
import { backgroundStep } from "../../operation-progress/background-operation-progress";
import { reportPartialTerminalCleanup } from "../../terminals/terminal-cleanup-progress";
import { Effect } from "effect";
import { HostDependencyError } from "../../../effect/host-errors";
import {
  type BrowserOwnerCleanupPort,
  closeOwnerBrowserTabs,
} from "../../browser/browser-owner-cleanup";
import type { TaskTerminalCleanupPort } from "../task-service";
import { type TaskCleanupProgressState } from "./task-cleanup-progress";

const terminalCount = ({ length }: readonly string[]) =>
  `${length} terminal${length === 1 ? "" : "s"}`;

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
      ({ closedTerminalIds }) =>
        closedTerminalIds.length > 0 && {
          details: [`Closed ${terminalCount(closedTerminalIds)}.`],
        },
    );
    if (terminalResult.closedTerminalIds.length > 0)
      progress.completedSteps.push(`closed ${terminalCount(terminalResult.closedTerminalIds)}`);
  });

/** Closes the browser tabs of the deleted tasks before the task store deletes them. */
export const runTaskBrowserTabCleanup = ({
  browserTabs,
  unassignedTargets,
  progress,
  taskId,
  workspaceId,
}: {
  browserTabs: BrowserOwnerCleanupPort | undefined;
  unassignedTargets: TaskSyncTargets | null;
  progress: TaskCleanupProgressState;
  taskId: string;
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
    const close = closeOwnerBrowserTabs(
      browserTabs,
      [{ kind: "task", workspaceId, taskId }],
      "task_delete.browser_tabs",
    );
    const closedTabs = yield* backgroundStep(
      { id: "browser-tabs", label: "Close task browser tabs" },
      Effect.gen(function* () {
        if (!unassignedTargets) return yield* close;
        // A tab can open on any checkout before the task's first launch.
        const targets = yield* unassignedTargets(workspaceId);
        let closed = false;
        for (const run of targets.values()) {
          if (run && (yield* run(close))) closed = true;
        }
        return closed;
      }),
      (closed) => closed && {},
    );
    if (closedTabs) progress.completedSteps.push("closed task browser tabs");
  });
