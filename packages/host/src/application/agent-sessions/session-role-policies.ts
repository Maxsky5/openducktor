import type { WorkspaceWorkflowPort } from "../../ports/task-workflow-port";
import type { SessionRolePolicyRead } from "@openducktor/contracts/runner-link";
import type {
  WorkflowRolePolicy,
  WorkflowRolePolicyResolver,
  WorkflowRolePolicyScope,
} from "@openducktor/core";
import type { PromptSettings, TaskWorkflow } from "@openducktor/workflows";
import {
  type AgentSessionControlSummary,
  availableOdtTools,
  type OdtToolSupport,
} from "@openducktor/contracts";
import { Effect, Exit, type Result } from "effect";
import {
  type HostError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";

const sessionKey = ({ workspaceId, externalSessionId }: WorkflowRolePolicyScope) =>
  JSON.stringify([workspaceId, externalSessionId]);
const startKey = ({ workspaceId, taskId, role, subagent }: WorkflowRolePolicyScope) =>
  JSON.stringify([workspaceId, taskId, role, subagent?.subagentId]);
const detailsOf = ({
  workspaceId,
  taskId,
  role,
}: Omit<WorkflowRolePolicyScope, "externalSessionId">) => ({
  workspaceId,
  taskId,
  role,
});

/** The tools and workspace access of a role in a task workflow version. */
export const workflowRolePolicyOf = (workflow: TaskWorkflow, role: string): WorkflowRolePolicy => {
  const workflowRole = workflow.role(role);
  return { tools: workflowRole.tools, readOnly: workflowRole.workspaceAccess === "read" };
};

/**
 * The typed failure for a session of a role that the task workflow version does not bind, such as
 * a stopped session of a role that a task move left behind.
 */
const unboundRole = (
  workflow: TaskWorkflow,
  scope: Omit<WorkflowRolePolicyScope, "externalSessionId">,
) =>
  workflow.hasRole(scope.role)
    ? undefined
    : new HostValidationError({
        field: "role",
        message: `Version ${workflow.reference.revision} of workflow "${workflow.reference.id}" has no ${scope.role} role, so the ${scope.role} session of task ${scope.taskId} cannot run. Start a session of a role of this version.`,
        details: detailsOf(scope),
      });

/**
 * The policy of the role of a session that starts, forks, or resumes now. The task workflow has
 * current role copies. The start, fork, or resume sends it to the runner, which binds it to the
 * session.
 */
export const sessionRolePolicyOf = (
  workflow: TaskWorkflow,
  scope: Omit<WorkflowRolePolicyScope, "externalSessionId">,
): Effect.Effect<WorkflowRolePolicy, HostError> => {
  const unbound = unboundRole(workflow, scope);
  return unbound
    ? Effect.fail(unbound)
    : Effect.succeed(workflowRolePolicyOf(workflow, scope.role));
};

/** Reads the role policy of a workflow session from the workflow of its task. */
export const createRolePolicyPreparer =
  (workflows: Pick<WorkspaceWorkflowPort, "sessionTaskWorkflow">) =>
  (
    scope: Pick<WorkflowRolePolicyScope, "workspaceId" | "taskId" | "role">,
  ): Effect.Effect<WorkflowRolePolicy, HostError> =>
    workflows.sessionTaskWorkflow(scope).pipe(
      Effect.mapError((cause) => toHostOperationError(cause, "session.role-policy")),
      Effect.flatMap((workflow) => sessionRolePolicyOf(workflow, scope)),
    );

/** Older runners validate every tool name on both launch and policy restore. */
export const runnerRolePolicy = (
  { tools, readOnly }: WorkflowRolePolicy,
  toolSupport: OdtToolSupport,
) => ({
  tools: availableOdtTools(tools, toolSupport),
  readOnly,
});

/** The reply text of a rejected approval of a read-only role, with the prompt settings of the role. */
export type ReadOnlyRejectionOf = (
  workflow: TaskWorkflow,
  scope: Pick<WorkflowRolePolicyScope, "workspaceId" | "role">,
) => Effect.Effect<string, HostError>;

/** Builds the read-only rejection text of a workflow with the prompt settings of its workspace. */
export const readOnlyRejectionWith =
  (
    promptSettings: (
      scope: { workspaceId: string },
      promptKeys: readonly string[],
    ) => Effect.Effect<PromptSettings, HostError>,
  ): ReadOnlyRejectionOf =>
  (workflow, scope) =>
    promptSettings({ workspaceId: scope.workspaceId }, workflow.prompts.readOnlyRejectionKeys).pipe(
      Effect.flatMap((settings) =>
        // A saved layer with a placeholder problem throws. It must reach the failure report.
        Effect.try({
          try: () => workflow.prompts.readOnlyRejection({ role: scope.role, settings }),
          catch: (cause) => toHostOperationError(cause, "approval-policy.read-only-rejection"),
        }),
      ),
    );

/**
 * Reads the role policy of saved workflow sessions from the workflow of their task. A task that the
 * server cannot read gives a rejection with the read failure, which the session gets at its first
 * policy read. With `readOnlyRejectionOf`, each bound session gets the read-only rejection text.
 */
export const readSessionRolePolicies = <E extends { readonly message: string }>(
  taskWorkflowOf: (scope: {
    workspaceId: string;
    taskId: string;
  }) => Effect.Effect<TaskWorkflow, E>,
  workspaceId: string,
  sessions: ReadonlyArray<Omit<WorkflowRolePolicyScope, "workspaceId">>,
  toolSupport: OdtToolSupport,
  readOnlyRejectionOf?: ReadOnlyRejectionOf,
): Effect.Effect<SessionRolePolicyRead[], HostError> =>
  Effect.gen(function* () {
    // Sessions of one task share its workflow read.
    const workflows = new Map<string, Result.Result<TaskWorkflow, E>>();
    const reads: SessionRolePolicyRead[] = [];
    for (const session of sessions) {
      const scope = { ...session, workspaceId };
      let workflow = workflows.get(scope.taskId);
      if (workflow === undefined) {
        workflow = yield* Effect.result(taskWorkflowOf(scope));
        workflows.set(scope.taskId, workflow);
      }
      if (workflow._tag === "Failure") {
        reads.push({
          status: "rejected",
          field: "taskId",
          message: `The ${scope.role} session of task ${scope.taskId} has no loaded role policy on this host: ${workflow.failure.message} Reload the task, then retry.`,
        });
        continue;
      }
      const unbound = unboundRole(workflow.success, scope);
      if (unbound) {
        reads.push({ status: "rejected", field: "role", message: unbound.message });
        continue;
      }
      reads.push({
        status: "bound",
        policy: runnerRolePolicy(workflowRolePolicyOf(workflow.success, scope.role), toolSupport),
        readOnlyRejection: readOnlyRejectionOf
          ? yield* readOnlyRejectionOf(workflow.success, scope)
          : null,
      });
    }
    return reads;
  });

/**
 * The role policies that the live sessions of a runner keep, keyed by workspace and runtime
 * session. The server decides each policy. A session that this runner did not start, such as a
 * session that runs on after a restart, gets its policy when its workspace restores.
 */
export type RunnerSessionRolePolicies = {
  /**
   * The policy that runtime adapters and approvals read. Each live session keeps its own policy, so
   * a role save reaches only the sessions that start after it.
   */
  readonly resolve: WorkflowRolePolicyResolver;
  /**
   * Runs a start, fork, or resume of a workflow session with `policy`. A new session
   * (`externalSessionId: null`) has the policy while the control runs, and keeps it under the
   * runtime identity that the control returns. A resumed session gets the policy at once and gets
   * its previous policy back when the control fails.
   */
  readonly bind: <E>(
    scope: WorkflowRolePolicyScope,
    policy: WorkflowRolePolicy,
    control: Effect.Effect<AgentSessionControlSummary, E>,
  ) => Effect.Effect<AgentSessionControlSummary, E>;
  /** Tells whether a saved session has no policy or rejection yet. */
  readonly lacks: (scope: WorkflowRolePolicyScope) => boolean;
  /** Keeps the policy that the server read for a saved session. */
  readonly prime: (scope: WorkflowRolePolicyScope, read: SessionRolePolicyRead) => void;
};

export const createRunnerSessionRolePolicies = (): RunnerSessionRolePolicies => {
  const sessions = new Map<string, WorkflowRolePolicy>();
  // The rejections that the server read for saved sessions.
  const rejections = new Map<string, { field: string; message: string }>();
  // Subagents of the same role can start concurrently, before they have a runtime ID.
  const starting = new Map<string, WorkflowRolePolicy>();
  return {
    bind: (scope, policy, control) => {
      if (scope.externalSessionId === null) {
        const key = startKey(scope);
        return Effect.acquireUseRelease(
          Effect.sync(() => starting.set(key, policy)),
          () =>
            control.pipe(
              Effect.tap((summary) =>
                Effect.sync(() =>
                  sessions.set(
                    sessionKey({ ...scope, externalSessionId: summary.externalSessionId }),
                    policy,
                  ),
                ),
              ),
            ),
          () => Effect.sync(() => starting.delete(key)),
        );
      }
      const key = sessionKey(scope);
      return Effect.acquireUseRelease(
        Effect.sync(() => {
          const previous = sessions.get(key);
          sessions.set(key, policy);
          return previous;
        }),
        () => control,
        (previous, exit) =>
          Effect.sync(() => {
            if (Exit.isSuccess(exit)) return;
            if (previous) sessions.set(key, previous);
            else sessions.delete(key);
          }),
      );
    },
    lacks: (scope) => !sessions.has(sessionKey(scope)) && !rejections.has(sessionKey(scope)),
    prime: (scope, read) => {
      if (read.status === "bound") sessions.set(sessionKey(scope), read.policy);
      else rejections.set(sessionKey(scope), { field: read.field, message: read.message });
    },
    resolve: (scope) => {
      if (scope.subagent) return scope.subagent.binding.rolePolicy;
      if (scope.externalSessionId === null) {
        const policy = starting.get(startKey(scope));
        if (policy) return policy;
        throw new HostValidationError({
          field: "externalSessionId",
          message: `The new ${scope.role} session of task ${scope.taskId} has no prepared role policy. Start the session from the task again.`,
          details: detailsOf(scope),
        });
      }
      const known = sessions.get(sessionKey(scope));
      if (known) return known;
      // A runtime that names a new session before it starts, such as Claude, reads the start policy.
      const started = starting.get(startKey(scope));
      if (started) return started;
      const rejection = rejections.get(sessionKey(scope));
      throw new HostValidationError({
        ...(rejection ?? {
          field: "taskId",
          message: `The ${scope.role} session of task ${scope.taskId} has no loaded role policy on this host. Reload the task, then retry.`,
        }),
        details: detailsOf(scope),
      });
    },
  };
};
