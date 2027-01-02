import {
  type AgentTranscriptModelSelection,
  type AgentSessionControlSummary,
  type AgentSessionAuthorizedRoot,
  type RunnerWorkspaceRef,
  type AgentSessionLiveRef,
  type RuntimeSessionScope,
  type SubagentActivation,
  type SubagentBinding,
  type SubagentLaunch,
  resolveRuntimeProfileId,
} from "@openducktor/contracts";
import type { ServerAgentRuntimes } from "@openducktor/contracts/runner-link";
import {
  agentSessionRefsEqual,
  agentSessionScopesEqual,
  exactModelProblem,
  type WorkflowRolePolicy,
  type WorkflowRolePolicyResolver,
  type RuntimeSessionImportRequest,
} from "@openducktor/core";
import { Effect } from "effect";
import type {
  AgentSessionLiveAdapterPort,
  AgentSessionLiveAdapterScope,
} from "../../ports/agent-session-live-adapter-port";
import type { AgentRuntimesReaderPort } from "../../ports/agent-runtimes-reader-port";
import type { RuntimeQueryReadPort } from "../../ports/runtime-query-read-port";
import type { AgentSessionLiveStateService } from "../agent-sessions/agent-session-live-state-service.types";
import type { RuntimeProfileService } from "../runtimes/runtime-profile-service";
import {
  type HostError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import { inheritedPolicy, nativeSessionPolicy } from "./permission-binding";

export type ActivationInput = Omit<AgentSessionLiveRef, "externalSessionId"> & {
  sessionScope: RuntimeSessionScope;
  model?: AgentTranscriptModelSelection | undefined;
  delegation?: SubagentLaunch | undefined;
};
const invalid = (message: string) => new HostValidationError({ field: "delegation", message });
const profileOf = (input: ActivationInput) =>
  resolveRuntimeProfileId(
    input.runtimeKind,
    input.runtimeProfileId ?? input.model?.runtimeProfileId,
  );

/** The live parent keeps the policy it had at activation, even after a settings save. */
export function createSubagentActivations(deps: {
  agentRuntimes: AgentRuntimesReaderPort;
  readSessionRootRefs: (
    scope: RunnerWorkspaceRef,
  ) => Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  runtimeProfiles: Pick<RuntimeProfileService, "requireProfileForKind">;
  queries: Pick<RuntimeQueryReadPort, "loadRuntimeCatalog">;
  live: Pick<AgentSessionLiveStateService, "read" | "sessionActivations">;
  resolveAdapter: (
    scope: AgentSessionLiveAdapterScope,
  ) => Effect.Effect<Pick<AgentSessionLiveAdapterPort, "isSessionReadOnly">, HostError>;
}) {
  const active = deps.live.sessionActivations;
  const checkTarget = (input: ActivationInput, profileId: string) =>
    Effect.gen(function* () {
      const { runtimeKind, model, workspaceId, runnerId, workingDirectory } = input;
      if (
        !model ||
        model.runtimeKind !== runtimeKind ||
        model.runtimeProfileId !== profileId ||
        model.profileId !== undefined
      )
        return yield* invalid(
          "Choose the exact harness, profile, provider and model without a native preset.",
        );
      const { profile } = yield* deps.runtimeProfiles.requireProfileForKind(
        runtimeKind,
        profileId,
        {
          rejectDisabled: true,
          rejectRemoved: true,
          rejectMissing: true,
          operation: "Start a subagent",
        },
      );
      if (!profile) return yield* invalid("This profile is unavailable. Select an active profile.");
      const catalog = yield* deps.queries
        .loadRuntimeCatalog({
          runnerId,
          workspaceId,
          runtimeKind,
          runtimeProfileId: profileId,
          workingDirectory,
          forSubagent: true,
        })
        .pipe(
          Effect.mapError(() =>
            invalid(
              `Cannot read the model catalog for “${profile.name}”. Check the runtime settings and select an available model.`,
            ),
          ),
        );
      if (catalog.models?.status !== "available")
        return yield* invalid(
          `The model catalog for “${profile.name}” is unavailable. Activate the profile and try again.`,
        );
      const problem = exactModelProblem(profile, catalog.models.catalog, model);
      if (problem) return yield* invalid(problem);
    });
  const sessionRole = (scope: RuntimeSessionScope, externalSessionId: string | null) =>
    scope.kind === "workflow" && externalSessionId !== null
      ? Effect.try({
          try: () => deps.resolveWorkflowRolePolicy({ ...scope, externalSessionId }),
          catch: (cause) => toHostOperationError(cause, "subagent.restoredRole"),
        })
      : Effect.succeed(null);
  // A persistent runtime can restore already running sessions without a start or resume RPC.
  const restoredOwner = (parent: AgentSessionLiveRef, settings: ServerAgentRuntimes) =>
    Effect.gen(function* () {
      const roots = yield* deps.readSessionRootRefs(parent);
      const matches = roots.filter((root) => agentSessionRefsEqual(root, parent));
      const [root] = matches;
      if (!root || matches.length !== 1) return;
      const { sessionScope: scope, externalSessionId } = root;
      const role = yield* sessionRole(scope, externalSessionId);
      const saved = scope.subagent?.binding;
      const target = yield* nativeSessionPolicy(
        settings,
        root.runtimeKind,
        scope,
        Boolean(role?.readOnly || saved?.rolePolicy.readOnly),
      );
      const binding = inheritedPolicy(scope, role, target, saved);
      return {
        scope: scope.subagent ? { ...scope, subagent: { ...scope.subagent, binding } } : scope,
        binding,
        profileId: profileOf(root),
      };
    });
  const sourcePolicy = (
    input: ActivationInput,
    source: AgentSessionLiveRef,
    settings: ServerAgentRuntimes,
    subagentId?: string,
  ) =>
    Effect.gen(function* () {
      const owner = active.get(source) ?? (yield* restoredOwner(source, settings));
      const failure = invalid(
        "The source session is no longer active in this checkout with the same permissions. Reopen it and try again.",
      );
      if (
        !owner ||
        (subagentId !== undefined && owner.scope.subagent?.subagentId !== subagentId) ||
        source.workspaceId !== input.workspaceId ||
        source.runnerId !== input.runnerId ||
        source.workingDirectory !== input.workingDirectory ||
        !agentSessionScopesEqual(owner.scope, input.sessionScope) ||
        resolveRuntimeProfileId(source.runtimeKind, source.runtimeProfileId) !== owner.profileId
      )
        return yield* failure;
      const current = yield* deps.live.read(source);
      if (
        current.type !== "live" ||
        current.session.statusUnavailableReason ||
        current.session.parentExternalSessionId ||
        !agentSessionRefsEqual(current.session.ref, source) ||
        resolveRuntimeProfileId(
          source.runtimeKind,
          current.session.runtimeProfileId ?? current.session.ref.runtimeProfileId,
        ) !== owner.profileId
      )
        return yield* failure;
      if (!active.get(source)) active.set(source, owner);
      const { binding } = owner;
      if (source.runtimeKind !== "codex" || binding.rolePolicy.readOnly) return binding;
      // A loaded Codex thread can be read-only even when the profile allows writes.
      const adapter = yield* deps.resolveAdapter({ ...source, runtimeProfileId: owner.profileId });
      if (!adapter.isSessionReadOnly || !(yield* adapter.isSessionReadOnly(source))) return binding;
      return { ...binding, rolePolicy: { ...binding.rolePolicy, readOnly: true } };
    });
  const prepare = (
    input: ActivationInput,
    externalSessionId: string | null,
    suppliedRole: WorkflowRolePolicy | null,
  ) =>
    Effect.gen(function* () {
      const { sessionScope, runtimeKind, delegation } = input;
      const role = suppliedRole ?? (yield* sessionRole(sessionScope, externalSessionId));
      const profileId = profileOf(input);
      const previous = externalSessionId ? active.get({ ...input, externalSessionId }) : undefined;
      const saved = sessionScope.subagent ?? previous?.scope.subagent;
      const request: SubagentLaunch | undefined = delegation ?? saved;
      if (request && externalSessionId === null) yield* checkTarget(input, profileId);
      const settings = yield* deps.agentRuntimes.readAgentRuntimes();
      const parent =
        request && "parent" in request
          ? yield* sourcePolicy(input, request.parent, settings)
          : request?.binding;
      let current = previous?.binding;
      if (request && "binding" in request && externalSessionId === null) {
        if (!request.source)
          return yield* invalid("Reopen the original subagent before switching runtimes.");
        current = yield* sourcePolicy(input, request.source, settings, request.subagentId);
      }
      const effectiveRole = role ?? parent?.rolePolicy ?? current?.rolePolicy ?? null;
      const target = yield* nativeSessionPolicy(
        settings,
        runtimeKind,
        sessionScope,
        Boolean(role?.readOnly || parent?.rolePolicy.readOnly || current?.rolePolicy.readOnly),
      );
      const binding = inheritedPolicy(sessionScope, effectiveRole, target, parent, current);
      const scope = request
        ? { ...sessionScope, subagent: { subagentId: request.subagentId, binding } }
        : sessionScope;
      return { profileId, binding, scope };
    });
  return {
    activate: <Input extends ActivationInput>(
      input: Input,
      externalSessionId: string | null,
      role: WorkflowRolePolicy | null,
      run: (
        input: Input,
        role: WorkflowRolePolicy | null,
      ) => Effect.Effect<AgentSessionControlSummary, HostError>,
    ): Effect.Effect<AgentSessionControlSummary & { delegation?: SubagentBinding }, HostError> =>
      Effect.gen(function* () {
        const session = yield* prepare(input, externalSessionId, role);
        const { scope, binding } = session;
        const result = yield* run(
          { ...input, sessionScope: scope },
          scope.subagent ? binding.rolePolicy : role,
        );
        active.set({ ...input, externalSessionId: result.externalSessionId }, session);
        return scope.subagent && externalSessionId === null
          ? { ...result, delegation: binding }
          : result;
      }),
    attachImport: (request: RuntimeSessionImportRequest, attach: Effect.Effect<void, HostError>) =>
      Effect.gen(function* () {
        const session = yield* prepare(request, request.externalSessionId, null);
        yield* attach;
        active.set(request, session);
      }),
    scopeFor: <T extends AgentSessionLiveRef & { sessionScope: RuntimeSessionScope }>(
      input: T,
    ): T => {
      const subagent: SubagentActivation | undefined = active.get(input)?.scope.subagent;
      return subagent ? { ...input, sessionScope: { ...input.sessionScope, subagent } } : input;
    },
  };
}
export type SubagentActivations = ReturnType<typeof createSubagentActivations>;
