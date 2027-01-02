import type { WorkflowRolePolicyScope } from "@openducktor/core";
import type { TaskWorkflow } from "@openducktor/workflows";
import { Effect } from "effect";
import {
  createRunnerSessionRolePolicies,
  readSessionRolePolicies,
} from "../application/agent-sessions/session-role-policies";
import { HostResourceError } from "../effect/host-errors";

/**
 * The role policies of a runner, with the server reads in one process. `prime` reads the policy of
 * a saved session as the server does when the workspace of the session restores; an undefined
 * workflow is a task that the server cannot read.
 */
export const createSessionRolePolicies = () => {
  const store = createRunnerSessionRolePolicies();
  return {
    resolve: store.resolve,
    bind: store.bind,
    prime: (scope: WorkflowRolePolicyScope, workflow: TaskWorkflow | undefined) => {
      const [read] = Effect.runSync(
        readSessionRolePolicies(
          () =>
            workflow
              ? Effect.succeed(workflow)
              : Effect.fail(
                  new HostResourceError({
                    resource: "task",
                    operation: "task.read",
                    message: `Task ${scope.taskId} was not found.`,
                  }),
                ),
          scope.workspaceId,
          [scope],
          { subagents: true, routines: true },
        ),
      );
      if (read) store.prime(scope, read);
    },
  };
};
