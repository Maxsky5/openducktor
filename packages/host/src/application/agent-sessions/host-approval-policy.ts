import type {
  AgentSessionAuthorizedRoot,
  AgentSessionLiveEnvelope,
  AgentSessionLivePendingApprovalRequest,
  AgentSessionLiveReplyApprovalInput,
  AgentSessionLiveRef,
  AgentSessionLiveSnapshot,
  RuntimeDescriptor,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import {
  agentSessionRefKey,
  normalizeOdtWorkflowToolName,
  type WorkflowRolePolicy,
  type WorkflowRolePolicyResolver,
  type WorkflowRolePolicyScope,
} from "@openducktor/core";
import { Deferred, Effect, Exit, FiberSet, Scope } from "effect";
import {
  HostValidationError,
  type HostError,
  errorMessage,
  toHostOperationError,
} from "../../effect/host-errors";
import type { RuntimeDefinitionsService } from "../runtimes/runtime-definitions-service";
import { resolveRuntimeDescriptor } from "../runtimes/runtime-request-resolution";
import type { AgentSessionLiveStateService } from "./agent-session-live-state-service";
import type { ApprovalReplyOptions } from "../../ports/agent-session-live-adapter-port";
import { resolveOwnedSessionRoot } from "./session-owner-resolution";
import { isInRunnerWorkspace, runnerWorkspaceScopeOf } from "./runner-workspace-scope";
import { createHostOperationWorkers } from "../../effect/host-operation-workers";

/** A read-only role may use the workflow tools of its policy. Reject its other tools that write. */
const requiresReadOnlyApprovalRejection = (
  role: WorkflowRolePolicy,
  request: AgentSessionLivePendingApprovalRequest,
  descriptor: RuntimeDescriptor,
): boolean => {
  if (!role.readOnly) return false;
  let permittedWorkflowTool = false;
  for (const name of [request.action?.name, request.tool?.name]) {
    if (!name) continue;
    const canonical = normalizeOdtWorkflowToolName(name, descriptor.workflowToolAliasesByCanonical);
    if (canonical) {
      if (!role.tools.some((tool) => tool === canonical)) return true;
      permittedWorkflowTool = true;
    }
    if (descriptor.readOnlyRoleBlockedTools.includes(name)) return true;
  }
  return !permittedWorkflowTool && request.mutation === "mutating";
};

export const createHostApprovalPolicy = (deps: {
  live: Pick<
    AgentSessionLiveStateService,
    "resolvePendingApproval" | "replyApproval" | "list" | "reportApprovalPolicyFailure"
  >;
  readRoots: (scope: RunnerWorkspaceRef) => Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  definitions: RuntimeDefinitionsService;
  /**
   * Reads the saved policy of a workflow session with the reply text of a rejected approval of its
   * role, from the current task workflow and prompt settings.
   */
  readReadOnlyRejection: (scope: WorkflowRolePolicyScope) => Effect.Effect<string, HostError>;
  /** The role policy that the live session kept from its start. */
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  reportFailure: (error: HostError) => Effect.Effect<void>;
  /** Answers a request of OpenDucktor itself, which no role policy covers. Null: a runtime owns it. */
  replyHostRequest: (
    input: AgentSessionLiveReplyApprovalInput,
  ) => Effect.Effect<void, HostError> | null;
}) => {
  const workers = createHostOperationWorkers();
  const scope = Scope.makeUnsafe();
  const background = Effect.runSync(Scope.provide(FiberSet.make<void>(), scope));
  const claims = new Map<string, { done: Deferred.Deferred<void, HostError>; issued: boolean }>();
  type Occurrence = { owner: AgentSessionLiveRef; requestId: string };
  const automatic = new Map<string, Occurrence>();
  const failures = new Map<string, Occurrence & { message: string }>();
  const publishFailures = (owner: AgentSessionLiveRef) => {
    const messages = [...failures.values()]
      .filter((failure) => agentSessionRefKey(failure.owner) === agentSessionRefKey(owner))
      .map((failure) => failure.message);
    return deps.live.reportApprovalPolicyFailure(
      owner,
      messages.length ? messages.join("\n") : null,
    );
  };
  const clearFailure = (key: string) =>
    Effect.suspend(() => {
      const failure = failures.get(key);
      if (!failure) return Effect.void;
      failures.delete(key);
      return publishFailures(failure.owner);
    });
  const clearResolved = (session: AgentSessionLiveSnapshot) =>
    Effect.gen(function* () {
      // Unavailable status does not prove that a native request resolved.
      if (session.statusUnavailableReason) return;
      const resolved = (value: Occurrence) =>
        agentSessionRefKey(value.owner) === agentSessionRefKey(session.ref) &&
        !session.pendingApprovals.some((request) => request.requestId === value.requestId);
      for (const [key, failure] of failures) if (resolved(failure)) yield* clearFailure(key);
      for (const [key, occurrence] of automatic) if (resolved(occurrence)) automatic.delete(key);
    });
  const reply = (
    input: AgentSessionLiveReplyApprovalInput,
    policyOnly = false,
  ): Effect.Effect<void, HostError> =>
    workers.run(
      Effect.suspend(() => {
        let owner: AgentSessionLiveRef = input;
        let requestId = input.requestId;
        let key = `unresolved\u0000${agentSessionRefKey(input)}\u0000${input.requestId}`;
        return Effect.gen(function* () {
          const resolved = yield* deps.live.resolvePendingApproval(input);
          owner = resolved.owner;
          requestId = resolved.request.requestId;
          const unresolvedKey = key;
          key = `${resolved.runtimeId}\u0000${agentSessionRefKey(owner)}\u0000${resolved.request.requestId}`;
          const unresolved = failures.get(unresolvedKey);
          if (unresolved) {
            failures.delete(unresolvedKey);
            failures.set(key, { ...unresolved, owner, requestId });
            if (agentSessionRefKey(unresolved.owner) !== agentSessionRefKey(owner)) {
              yield* publishFailures(unresolved.owner);
              yield* publishFailures(owner);
            }
          }
          // A native ID in a replacement runtime names a new occurrence.
          const replaced = (priorKey: string, occurrence: Occurrence) =>
            priorKey !== key &&
            occurrence.requestId === requestId &&
            agentSessionRefKey(occurrence.owner) === agentSessionRefKey(owner);
          for (const [priorKey, failure] of failures)
            if (replaced(priorKey, failure)) yield* clearFailure(priorKey);
          for (const [priorKey, occurrence] of automatic)
            if (replaced(priorKey, occurrence)) automatic.delete(priorKey);
          if (policyOnly && automatic.has(key)) return;
          if (policyOnly) automatic.set(key, { owner, requestId: resolved.request.requestId });
          const ownerScope = runnerWorkspaceScopeOf(resolved.owner);
          const roots = yield* deps.readRoots(ownerScope);
          const sessions = yield* deps.live.list(ownerScope);
          const root = yield* resolveOwnedSessionRoot({ ref: resolved.owner, roots, sessions });
          const descriptor = yield* resolveRuntimeDescriptor(
            deps.definitions,
            resolved.owner.runtimeKind,
          );
          const scope = root.sessionScope;
          const workflowSession: WorkflowRolePolicyScope | null =
            scope.kind === "workflow"
              ? {
                  workspaceId: scope.workspaceId,
                  taskId: scope.taskId,
                  role: scope.role,
                  externalSessionId: root.externalSessionId,
                }
              : null;
          const workflowRole =
            scope.subagent?.binding.rolePolicy ??
            (workflowSession
              ? yield* Effect.try({
                  try: () => deps.resolveWorkflowRolePolicy(workflowSession),
                  catch: (cause) => toHostOperationError(cause, "approval-policy.role-policy"),
                })
              : null);
          const restricted = scope.subagent?.binding;
          if (!policyOnly && restricted && input.outcome === "approve_always")
            return yield* new HostValidationError({
              field: "outcome",
              message:
                "A subagent cannot grant permanent access. Approve once or reject the request.",
            });
          const forbidden =
            restricted &&
            [resolved.request.action?.name, resolved.request.tool?.name].some((name) => {
              const canonical =
                name &&
                normalizeOdtWorkflowToolName(name, descriptor.workflowToolAliasesByCanonical);
              return canonical && !restricted.mcpTools.includes(canonical);
            });
          const reject =
            forbidden ||
            (workflowRole !== null &&
              requiresReadOnlyApprovalRejection(workflowRole, resolved.request, descriptor));
          if (policyOnly && !reject) return;
          const outcome = reject ? "reject" : input.outcome;
          if (
            resolved.request.supportedReplyOutcomes &&
            !resolved.request.supportedReplyOutcomes.includes(outcome)
          )
            return yield* new HostValidationError({
              field: "outcome",
              message:
                "The native approval does not support the required reply. Review the pending request in the selected runtime.",
            });
          const prior = claims.get(key);
          if (prior) return yield* Deferred.await(prior.done);
          const claim = { done: Deferred.makeUnsafe<void, HostError>(), issued: false };
          claims.set(key, claim);
          const work = Effect.gen(function* () {
            let message = input.message;
            if (reject && restricted)
              message =
                "The parent does not permit this action. Return the limitation to the parent.";
            else if (reject && workflowSession)
              message = yield* deps.readReadOnlyRejection(workflowSession);
            const replyInput: AgentSessionLiveReplyApprovalInput = {
              ...resolved.owner,
              requestId: resolved.request.requestId,
              outcome,
            };
            if (message !== undefined) replyInput.message = message;
            const replyOptions: ApprovalReplyOptions = {
              onIssued: () => {
                claim.issued = true;
              },
            };
            if (reject) replyOptions.denialSource = "read_only_role";
            yield* deps.live.replyApproval(replyInput, replyOptions);
            yield* clearFailure(key);
          });
          const result = yield* Effect.exit(work);
          if (Exit.isFailure(result) && !claim.issued) claims.delete(key);
          yield* Deferred.done(claim.done, result);
          return yield* Deferred.await(claim.done);
        }).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              const message = `Workflow approval policy failed: ${errorMessage(error)} Review the pending request. No permission bypass is available.`;
              if (failures.get(key)?.message !== message) {
                failures.set(key, { owner, requestId, message });
                yield* publishFailures(owner);
              }
              return yield* Effect.fail(error);
            }),
          ),
        );
      }),
    );
  const observe = (envelope: AgentSessionLiveEnvelope) => {
    const sessions =
      envelope.type === "snapshot"
        ? envelope.sessions
        : envelope.type === "session_upsert"
          ? [envelope.session]
          : [];
    if (envelope.type === "task_session_records_updated") {
      Effect.runSync(
        FiberSet.run(
          background,
          reconcile(runnerWorkspaceScopeOf(envelope)).pipe(Effect.catch(deps.reportFailure)),
        ),
      );
      return;
    }
    for (const session of sessions) {
      Effect.runSync(
        FiberSet.run(background, clearResolved(session).pipe(Effect.catch(deps.reportFailure))),
      );
      if (session.statusUnavailableReason) continue;
      for (const request of session.pendingApprovals) {
        if (request.routineReview) continue;
        Effect.runSync(
          FiberSet.run(
            background,
            reply({ ...session.ref, requestId: request.requestId, outcome: "reject" }, true).pipe(
              Effect.catch(deps.reportFailure),
            ),
          ),
        );
      }
    }
  };
  const reconcile = (scope: RunnerWorkspaceRef) =>
    Effect.gen(function* () {
      const sessions = yield* deps.live.list(scope);
      for (const [key, occurrence] of automatic)
        if (isInRunnerWorkspace(occurrence.owner, scope)) automatic.delete(key);
      for (const session of sessions) yield* clearResolved(session);
      observe({ type: "snapshot", ...scope, sessions: [...sessions], messageQueues: [] });
    });
  return {
    reply: (input: AgentSessionLiveReplyApprovalInput) =>
      deps.replyHostRequest(input) ?? reply(input),
    observe,
    reconcile,
    shutdown: () => Scope.close(scope, Exit.void).pipe(Effect.ensuring(workers.shutdown())),
  };
};

export type HostApprovalPolicy = ReturnType<typeof createHostApprovalPolicy>;
