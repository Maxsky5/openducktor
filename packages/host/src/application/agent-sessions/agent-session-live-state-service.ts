import { createLiveWorkflowObservations } from "./live-workflow-observations";
import {
  createLaunchMcpNoticeWrapper,
  createLiveObservationPublications,
} from "./live-observation-publications";
import { createStartedSessionRoots } from "./started-session-roots";
import { createComposerPredictions } from "./composer-predictions";
import { createWorkflowLaunchHold } from "./workflow-launch-hold";
import {
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveReadInput,
  type AgentSessionLiveReadResult,
  type AgentSessionLiveSnapshot,
  agentSessionContextUsageSchema,
  agentSessionLiveLoadDiffResultSchema,
  agentSessionLiveReadResultSchema,
  defaultRuntimeProfileId,
  isAgentSessionLiveStateEnvelope,
  type RunnerWorkspaceRef,
  isAcceptedUserMessage,
} from "@openducktor/contracts";
import { agentSessionRefKey, runnerWorkspaceKey } from "@openducktor/core";
import { Effect } from "effect";
import { type HostError, HostInvariantError, HostValidationError } from "../../effect/host-errors";
import { createKeyedSharedFlight } from "../../effect/shared-flight";
import { parseAdapterOutput } from "../../effect/zod-output";
import type {
  AgentSessionLiveAdapterChange,
  AgentSessionLiveAdapterPort,
} from "../../ports/agent-session-live-adapter-port";
import { createAgentSessionLiveEnvelopePublisher } from "./agent-session-live-envelope";
import { createLiveChangePublisher } from "./agent-session-live-change-publisher";
import { createRuntimeSessionEngagement } from "./agent-session-runtime-engagement";
import { createLiveStateCoordinator } from "./live-state-coordinator";
import { createAgentSessionLiveRuntimeLifecycle } from "./agent-session-live-runtime-lifecycle";
import { readAdapterSnapshots } from "./agent-session-live-validation";
import { createAgentSessionExecutionEpisodes } from "./agent-session-execution-episodes";
import { createStartupPreparationFinalizer } from "./startup-preparation-receipt";
import { expectPreparationRuntime } from "./session-startup-progress";
import { createLiveSessionStartAdmission } from "./live-session-start-admission";
import { createLiveSessionProfileResolver } from "./live-session-profile-resolver";
import {
  createLiveSessionControlOperations,
  type LiveSessionControlRunner,
  type ResolvedLiveSessionControlRunner,
} from "./live-session-control-operations";
import { isInRunnerWorkspace, runnerWorkspaceScopeOf } from "./runner-workspace-scope";

export type { AgentSessionLiveFaultLogger } from "./agent-session-live-envelope";

export type {
  AgentSessionLiveControlPort,
  AgentSessionLiveStateService,
  CreateAgentSessionLiveStateServiceInput,
};
import type {
  AgentSessionLiveControlPort,
  AgentSessionLiveStateService,
  CreateAgentSessionLiveStateServiceInput,
} from "./agent-session-live-state-service.types";

export const createAgentSessionLiveStateService = ({
  readModelPreferences,
  adapterRegistry,
  runtimeAdmission,
  readSessionRootRefs,
  resolveSessionProfileId,
  processStartAdmission,
  primeRolePolicies,
  faultLog,
  publish,
  batchPublications,
  liveSequence = { value: 0 },
  observeWorkflowInput,
  projectLiveEnvelope,
  coordinator = createLiveStateCoordinator(),
  persistence,
  onRuntimeRegistered,
}: CreateAgentSessionLiveStateServiceInput): AgentSessionLiveStateService => {
  const startedRoots = createStartedSessionRoots();
  const resolveProfileId = createLiveSessionProfileResolver({
    adapterRegistry,
    startedRoots,
    resolveSessionProfileId,
  });
  const withStartAdmission = createLiveSessionStartAdmission(
    runtimeAdmission,
    processStartAdmission,
    resolveProfileId,
  );
  // Workspace checkouts that a renderer observes, by `runnerWorkspaceKey`.
  const observedScopes = new Map<string, RunnerWorkspaceRef>();
  // Native events keep a restored checkout current, so attachments do not read it again.
  const restoredScopes = new Set<string>();
  const restoration = createKeyedSharedFlight<string, void, HostError>();
  // Runtime reads can wait on the network, so they need a gate that does not block live events.
  const refreshGate = createLiveStateCoordinator();
  // Transient admission guard that spans the probe and the native continuation for one session.
  const workflowLaunchHold = createWorkflowLaunchHold();
  const observations = createLiveWorkflowObservations();
  const projectSnapshot = (snapshot: AgentSessionLiveSnapshot) =>
    observations.project(workflowLaunchHold.project(snapshot));
  const executionEpisodes = createAgentSessionExecutionEpisodes();
  const engagement = createRuntimeSessionEngagement();
  // One publication position lets independent live consumers compare the history they applied.
  const publishProjected = createAgentSessionLiveEnvelopePublisher(
    (envelope) => {
      if (
        envelope.type === "transcript_event" &&
        isAcceptedUserMessage(envelope.event) &&
        envelope.event.submissionId
      ) {
        const { sessionRef, submissionId, messageId } = envelope.event;
        observations.accept({
          type: "submission_acknowledged",
          acknowledgement: { ref: sessionRef, submissionId, messageId, kind: "message" },
        });
      }
      composerPredictions.observe(envelope);
      observeWorkflowInput?.(envelope);
      publish(
        isAgentSessionLiveStateEnvelope(envelope) || envelope.type === "transcript_event"
          ? { ...envelope, sequence: ++liveSequence.value }
          : envelope,
      );
    },
    faultLog,
    persistence,
  );
  const publishEnvelopeResult: typeof publishProjected = (envelope, provenance) =>
    (projectLiveEnvelope?.(envelope) ?? Effect.succeed(envelope)).pipe(
      Effect.flatMap((projected) => publishProjected(projected, provenance)),
    );
  const publishEnvelope = (envelope: AgentSessionLiveEnvelope) =>
    publishEnvelopeResult(
      envelope.type === "snapshot" ? { ...envelope, ...observations.snapshot(envelope) } : envelope,
    ).pipe(
      Effect.flatMap((faultLogFailure) =>
        faultLogFailure ? Effect.fail(faultLogFailure) : Effect.void,
      ),
    );
  const publishChanges = createLiveChangePublisher({
    workflowLaunchHold,
    executionEpisodes,
    projectSnapshot,
    publishEnvelopeResult,
    batchPublications,
    acceptComposerPrediction: (change) => composerPredictions.accept(change),
  });
  const listSnapshots = (scope: RunnerWorkspaceRef) =>
    Effect.gen(function* () {
      const flattened = yield* readAdapterSnapshots(adapterRegistry.list(), (snapshot) =>
        isInRunnerWorkspace(snapshot.ref, scope),
      );
      const seen = new Set<string>();
      for (const snapshot of flattened) {
        const key = agentSessionRefKey(snapshot.ref);
        if (seen.has(key)) {
          return yield* Effect.fail(
            new HostInvariantError({
              invariant: "agent_session_live_snapshot_has_one_owner",
              message: `Multiple live runtimes projected session '${snapshot.ref.externalSessionId}' in '${snapshot.ref.workingDirectory}'.`,
              details: { ref: snapshot.ref },
            }),
          );
        }
        seen.add(key);
      }
      return executionEpisodes.replaceSnapshots(scope, flattened.map(projectSnapshot));
    });
  const refreshAdapters = (
    scope: RunnerWorkspaceRef,
    adapters: ReadonlyArray<AgentSessionLiveAdapterPort>,
  ): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      const roots = startedRoots.merge(
        readSessionRootRefs ? yield* readSessionRootRefs(scope) : [],
        scope,
      );
      if (primeRolePolicies) yield* primeRolePolicies(scope, roots);
      yield* Effect.forEach(
        adapters,
        (adapter) =>
          adapter.refreshSnapshots?.(
            scope,
            roots.filter(
              (root) =>
                root.runtimeKind === adapter.binding.runtimeKind &&
                (root.runtimeProfileId ?? defaultRuntimeProfileId(root.runtimeKind)) ===
                  adapter.binding.runtimeProfileId,
            ),
          ) ?? Effect.void,
      );
    });
  // Run inside `refreshGate`. Observe the checkout before listing adapters, so a runtime that
  // registers during the read restores this checkout itself.
  const restoreScope = (scope: RunnerWorkspaceRef): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      const key = runnerWorkspaceKey(scope);
      observedScopes.set(key, scope);
      yield* refreshAdapters(scope, adapterRegistry.list());
      restoredScopes.add(key);
    });
  const lifecycle = createAgentSessionLiveRuntimeLifecycle({
    admitRoot: startedRoots.accept,
    releaseRoot: startedRoots.releaseSession,
    adapterRegistry,
    coordinator,
    publishChanges,
    publishEnvelope,
    listSnapshots,
    // A new shared runtime restores the exact roots of every checkout a renderer observes.
    // A failed checkout gets its own fault, so it cannot stop the runtime for the others.
    refreshSnapshots: (adapter) =>
      adapter.refreshSnapshots
        ? refreshGate.run(
            Effect.forEach([...observedScopes], ([key, scope]) =>
              refreshAdapters(scope, [adapter]).pipe(
                Effect.catch((cause) => {
                  // The next attachment restores the checkout again.
                  restoredScopes.delete(key);
                  return publishEnvelope({
                    type: "fault",
                    ...scope,
                    operation: "agent-session-live.restore-runtime-sessions",
                    message: `Cannot restore the ${adapter.binding.runtimeKind} sessions of this repository: ${cause.message}`,
                  });
                }),
              ),
            ),
          )
        : Effect.void,
    observedScopes: () => [...observedScopes.values()],
    onDetach: (binding) => {
      workflowLaunchHold.releaseRuntime(binding);
      startedRoots.releaseRuntime(binding);
    },
  });
  /** The live adapter of a session, or null when no runtime holds it. */
  const resolveLiveAdapter = (
    input: AgentSessionLiveReadInput,
  ): Effect.Effect<AgentSessionLiveAdapterPort | null, HostError> =>
    resolveProfileId(input).pipe(
      Effect.flatMap((runtimeProfileId) =>
        adapterRegistry.resolveForScope({ ...input, runtimeProfileId }),
      ),
      Effect.map((value): AgentSessionLiveAdapterPort | null => value),
      Effect.catchTag("HostResourceError", () => Effect.succeed(null)),
    );
  const readSession: AgentSessionLiveStateService["read"] = (input) =>
    Effect.gen(function* () {
      const adapter = yield* resolveLiveAdapter(input);
      if (!adapter) return { type: "missing", ref: input } satisfies AgentSessionLiveReadResult;
      const result = yield* adapter.readSnapshot(input);
      const parsed = yield* parseAdapterOutput(
        agentSessionLiveReadResultSchema,
        result,
        "agent-session-live.read",
      );
      if (parsed.type === "missing") return parsed;
      yield* expectPreparationRuntime(adapter.binding.runtimeId);
      return {
        ...parsed,
        session: executionEpisodes.snapshotWithEpisode(
          projectSnapshot({
            ...parsed.session,
            runtimeProfileId: adapter.binding.runtimeProfileId,
          }),
        ),
      };
    });
  // Published changes reach the owner through closures, which run only after construction.
  const composerPredictions = createComposerPredictions({
    coordinator,
    observations,
    readSession,
    publishChanges,
    resolveAdapter: resolveLiveAdapter,
    faultLog,
  });
  const runResolvedControl: ResolvedLiveSessionControlRunner = (
    scope,
    runtimeProfileId,
    control,
    isCommitted = () => false,
  ) =>
    Effect.gen(function* () {
      const adapter = engagement.trackControls(
        yield* adapterRegistry.resolveControlForScope({ ...scope, runtimeProfileId }),
      );
      const result = yield* control(adapter);
      // A committed native change stays valid when the runtime detaches right after it.
      if (isCommitted(result)) return result;
      yield* lifecycle.requireAttached(adapter.binding);
      yield* expectPreparationRuntime(adapter.binding.runtimeId);
      return result;
    });
  const runControl: LiveSessionControlRunner = (scope, control, isCommitted) =>
    resolveProfileId(scope).pipe(
      Effect.flatMap((runtimeProfileId) =>
        runResolvedControl(scope, runtimeProfileId, control, isCommitted),
      ),
    );

  // A lifecycle action drains admitted controls. It stops and releases the sessions itself.
  const runAdmittedControl: typeof runControl = (scope, control, isCommitted) =>
    resolveProfileId(scope).pipe(
      Effect.flatMap((runtimeProfileId) =>
        runtimeAdmission.admit(
          runtimeProfileId,
          runResolvedControl(scope, runtimeProfileId, control, isCommitted),
        ),
      ),
    );

  const wrapMcpLaunch = createLaunchMcpNoticeWrapper({
    coordinator,
    observations,
    readSession,
    publishChanges,
    withStartAdmission,
  });

  const controls = createLiveSessionControlOperations({
    readModelPreferences,
    adapterRegistry,
    engagement,
    lifecycle,
    observations,
    clearComposerPrediction: composerPredictions.clear,
    startedRoots,
    withStartAdmission,
    wrapMcpLaunch,
    runControl,
    runResolvedControl,
    runAdmittedControl,
    releaseWorkflowLaunchHold: (ref) => service.holdWorkflowLaunch(ref, false),
  });
  const service: AgentSessionLiveStateService = {
    composerPredictions: {
      enabled: composerPredictions.enabled,
      initialize: composerPredictions.initialize,
      setEnabled: composerPredictions.setEnabled,
      dispose: composerPredictions.dispose,
    },
    finalizeStartupPreparation: createStartupPreparationFinalizer({
      adapterRegistry,
      coordinator,
      resolveProfileId,
      read: readSession,
      requireAttached: lifecycle.requireAttached,
      publish: publishEnvelope,
      sequence: () => liveSequence.value,
    }),
    readStartedRoots: startedRoots.read,
    sessionActivations: startedRoots.activations,
    resolvePendingApproval: (input) =>
      resolveProfileId(input).pipe(
        Effect.flatMap((runtimeProfileId) =>
          adapterRegistry.resolveForScope({ ...input, runtimeProfileId }),
        ),
        Effect.flatMap((adapter) =>
          adapter
            .resolvePendingApproval(input)
            .pipe(Effect.map((result) => ({ ...result, runtimeId: adapter.binding.runtimeId }))),
        ),
      ),
    ...createLiveObservationPublications({
      coordinator,
      observations,
      publishChanges,
      publishEnvelope,
      readSession,
    }),
    holdWorkflowLaunch: (ref, held) =>
      coordinator.run(
        Effect.gen(function* () {
          const deferred = held ? undefined : workflowLaunchHold.release(ref);
          if (!held && !deferred) return;
          const runtimeProfileId = yield* resolveProfileId(ref);
          const adapter = yield* adapterRegistry.resolveForScope({ ...ref, runtimeProfileId });
          if (held) workflowLaunchHold.acquire(ref, adapter.binding);
          const result = yield* adapter.readSnapshot(ref);
          if (result.type === "live") {
            const changes: AgentSessionLiveAdapterChange[] = [
              { type: "session_upsert", snapshot: result.session },
            ];
            if (result.session.activity === "idle" && deferred) changes.push(...deferred);
            yield* publishChanges(changes);
          }
        }),
      ),
    attach: (input) =>
      Effect.gen(function* () {
        const scope = runnerWorkspaceScopeOf(input);
        const key = runnerWorkspaceKey(scope);
        if (!restoredScopes.has(key)) {
          yield* restoration.run(key, refreshGate.run(restoreScope(scope)));
        }
        return yield* coordinator.run(
          listSnapshots(scope).pipe(
            Effect.map((snapshots) => ({
              type: "snapshot" as const,
              ...scope,
              sessions: [...snapshots],
              // The server fills the message queues.
              messageQueues: [],
              ...observations.snapshot(scope),
              sequence: liveSequence.value,
            })),
          ),
        );
      }),
    refresh: (input) =>
      refreshGate.run(
        Effect.gen(function* () {
          const scope = runnerWorkspaceScopeOf(input);
          yield* restoreScope(scope);
          yield* coordinator.run(
            Effect.gen(function* () {
              const snapshots = yield* listSnapshots(scope);
              yield* publishEnvelope({
                type: "snapshot",
                ...scope,
                sessions: [...snapshots],
                messageQueues: [],
              });
            }),
          );
        }),
      ),
    list: (input) => coordinator.run(listSnapshots(runnerWorkspaceScopeOf(input))),
    listRuntimeSessions: (runtimeProfileId) =>
      coordinator.run(
        Effect.forEach(
          adapterRegistry
            .list()
            .filter((adapter) => adapter.binding.runtimeProfileId === runtimeProfileId),
          (adapter) =>
            readAdapterSnapshots([adapter], () => true).pipe(
              Effect.map((snapshots) => engagement.affected(adapter.binding, snapshots)),
            ),
        ).pipe(
          Effect.map((snapshots) =>
            snapshots.flat().map((snapshot) => executionEpisodes.snapshotWithEpisode(snapshot)),
          ),
        ),
      ),
    read: (input) => coordinator.run(readSession(input)),
    loadContext: (input) =>
      resolveProfileId(input).pipe(
        Effect.flatMap((runtimeProfileId) =>
          adapterRegistry.resolveForScope({ ...input, runtimeProfileId }),
        ),
        Effect.flatMap((adapter) => adapter.loadContext(input)),
        Effect.flatMap((result) =>
          parseAdapterOutput(
            agentSessionContextUsageSchema.nullable(),
            result,
            "agent-session-live.load-context",
          ),
        ),
      ),
    loadSessionDiff: (input) =>
      resolveProfileId(input).pipe(
        Effect.flatMap((runtimeProfileId) =>
          adapterRegistry.resolveForScope({ ...input, runtimeProfileId }),
        ),
        Effect.flatMap((adapter) => {
          if (!adapter.loadSessionDiff) {
            return Effect.fail(
              new HostValidationError({
                field: "runtimeKind",
                message: `Runtime '${input.runtimeKind}' does not expose live session diff state.`,
                details: { runtimeKind: input.runtimeKind },
              }),
            );
          }
          return adapter.loadSessionDiff(input);
        }),
        Effect.flatMap((result) =>
          parseAdapterOutput(
            agentSessionLiveLoadDiffResultSchema,
            result,
            "agent-session-live.load-diff",
          ),
        ),
      ),
    ...controls,
    registerRuntimeAdapter: (adapter) =>
      lifecycle
        .registerRuntimeAdapter(adapter)
        .pipe(Effect.tap(() => Effect.sync(() => onRuntimeRegistered?.(adapter)))),
    releaseRuntime: lifecycle.releaseRuntime,
    createRuntimeRegistration: lifecycle.createRuntimeRegistration,
  };
  return service;
};
