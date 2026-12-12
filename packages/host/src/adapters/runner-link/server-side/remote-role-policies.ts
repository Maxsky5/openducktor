import type { WorkflowRolePolicy, WorkflowRolePolicyScope } from "@openducktor/core";
import type { Effect } from "effect";
import { HOST_ERRORS, type HostError } from "../../../effect/host-errors";
import type { RunnerPort } from "../../../ports/runner-port";
import { runnerCaller } from "../link-caller";

const scopeOf = ({
  workspaceId,
  taskId,
  role,
  externalSessionId,
}: WorkflowRolePolicyScope): WorkflowRolePolicyScope => ({
  workspaceId,
  taskId,
  role,
  externalSessionId,
});

/** The role policies that the live sessions of the runner keep, for the server. */
export type RemoteRolePolicies = {
  /** The policy that a live session keeps, as its runtime adapter reads it. */
  readonly read: (scope: WorkflowRolePolicyScope) => Effect.Effect<WorkflowRolePolicy, HostError>;
};

/**
 * The server decides each role policy, and the runner keeps it for its runtime adapters. A start,
 * fork, or resume sends the policy in its `live.*` operation.
 */
export const createRemoteRolePolicies = (runner: RunnerPort): RemoteRolePolicies => {
  const call = runnerCaller(runner, HOST_ERRORS);
  return {
    read: (scope) => call("rolePolicy.resolve", { scope: scopeOf(scope) }),
  };
};
