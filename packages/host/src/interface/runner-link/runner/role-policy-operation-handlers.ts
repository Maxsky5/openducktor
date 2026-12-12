import type { ROLE_POLICY_OPERATIONS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { RunnerSessionRolePolicies } from "../../../application/agent-sessions/session-role-policies";
import { HostValidationError, toHostOperationError } from "../../../effect/host-errors";
import type { OperationHandlers } from "../runner-link-operations";

/** Runs the `rolePolicy.*` operations of the server with the role policies of the runner. */
export const createRolePolicyOperationHandlers = (
  policies: Pick<RunnerSessionRolePolicies, "resolve">,
): OperationHandlers<typeof ROLE_POLICY_OPERATIONS> => ({
  "rolePolicy.resolve": ({ scope }) =>
    Effect.try({
      try: () => {
        const policy = policies.resolve(scope);
        return { tools: policy.tools, readOnly: policy.readOnly };
      },
      catch: (cause) =>
        cause instanceof HostValidationError
          ? cause
          : toHostOperationError(cause, "rolePolicy.resolve"),
    }),
});
