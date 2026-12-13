import { Effect } from "effect";
import { HostInvariantError } from "../../../effect/host-errors";
import type { TaskStorePort } from "../../../ports/task-repository-ports";

export const loadTaskSessions = (
  store: Pick<TaskStorePort, "listAgentSessionsForTasks">,
  scope: { workspaceId: string; taskId: string; rootsOnly?: boolean },
) =>
  Effect.gen(function* () {
    const request: Parameters<TaskStorePort["listAgentSessionsForTasks"]>[0] = {
      workspaceId: scope.workspaceId,
      taskIds: [scope.taskId],
    };
    if (scope.rootsOnly) request.rootsOnly = true;
    const [record] = yield* store.listAgentSessionsForTasks(request);
    if (!record)
      return yield* new HostInvariantError({
        invariant: "task-agent-sessions-result",
        message: `Task store returned no session result for task: ${scope.taskId}`,
        details: scope,
      });
    return record.agentSessions;
  });
