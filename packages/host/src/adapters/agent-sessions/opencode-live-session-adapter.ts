import { sideChatForkFromHistory } from "./side-chat-fork";
import { liveSessionRefKey, toLiveSessionRef } from "./live-session-ref";
import { runnerWorkspaceScopeOf } from "../../application/agent-sessions/runner-workspace-scope";
import { createRuntimeSessionImportAdapter } from "./runtime-session-import-adapter";
import { createRuntimeQueryAdapter } from "./runtime-query-adapter";
import {
  unsupportedGeneratedImageSource,
  unsupportedGeneratedImageOperations,
} from "./generated-image-unsupported";
import type { OpencodeSessionRuntimeSignal } from "@openducktor/adapters-opencode-sdk";
import {
  type AgentSessionContextUsage,
  type AgentSessionLiveLoadContextInput,
  type AgentSessionAuthorizedRoot,
  type RunnerWorkspaceRef,
  agentSessionTranscriptEventSchema,
  isAgentSessionTranscriptEventType,
} from "@openducktor/contracts";
import { runnerWorkspaceKey } from "@openducktor/core";
import { Effect } from "effect";
import { redactError } from "../../domain/runtimes/secret-redaction";
import { type HostError, HostOperationError, toHostOperationError } from "../../effect/host-errors";
import type {
  AgentSessionLiveAdapterChange,
  AgentSessionLiveAdapterMutation,
  AgentSessionRuntimeAdapterPort,
} from "../../ports/agent-session-live-adapter-port";
import type {
  CreateOpenCodeLiveSessionAdapterPreparerInput,
  OpenCodeLiveSessionAdapterPreparer,
  OpenCodeLiveSessionObserver,
  OpenCodeRuntimeSessionAdapterPreparer,
  PreparedOpenCodeLiveSessionAdapter,
} from "./opencode-live-session-adapter-contract";
import {
  requireRuntime,
  stateEffect,
  toRuntimeSignalChanges,
} from "./opencode-live-session-normalization";
import { createOpenCodeAdapterRelease } from "./opencode-live-session-release";
import { createOpenCodeLiveSessionState } from "./opencode-live-session-state";
import { createOpenCodeSessionControlAdapter } from "./opencode-session-control-adapter";
import { createSerialLane } from "../../effect/serial-gate";
import { createOpenCodeDesignerApprovals } from "./opencode-approval-authorization";

export type {
  CreateOpenCodeLiveSessionAdapterPreparerInput,
  OpenCodeLiveSessionAdapterPreparer,
  OpenCodeLiveSessionObserver,
  OpenCodeRuntimeSessionAdapterPreparer,
  PreparedOpenCodeLiveSessionAdapter,
};

export const createOpenCodeLiveSessionAdapterPreparer = ({
  liveSessionLifecycle,
  prepareRuntime,
  resolveWorkflowRolePolicy,
  createAgentAssets,
  designerApprovals,
}: CreateOpenCodeLiveSessionAdapterPreparerInput): OpenCodeRuntimeSessionAdapterPreparer => {
  let nextOccurrence = 1;
  return (runtimeInput, observer, connection, options) =>
    Effect.gen(function* () {
      const runtime = yield* requireRuntime(runtimeInput);
      const prepared = yield* Effect.tryPromise({
        try: (signal) => {
          const base = {
            runtimeId: runtime.runtimeId,
            runtimeEndpoint: runtime.runtimeRoute.endpoint,
            connection,
            signal,
          };
          return prepareRuntime(
            options?.globalConfigDirectory
              ? { ...base, globalConfigDirectory: options.globalConfigDirectory }
              : base,
          );
        },
        catch: (cause) =>
          toHostOperationError(
            connection.redact ? redactError(cause, connection.redact) : cause,
            "opencode-live-session.prepare-runtime",
            {
              runtimeId: runtime.runtimeId,
            },
          ),
      });
      const state = createOpenCodeLiveSessionState({
        runtime,
        nextOccurrenceId: () => `opencode-pending-${nextOccurrence++}`,
        resolveWorkflowRolePolicy,
      });
      const runtimeLane = createSerialLane();
      const binding = liveSessionLifecycle.createRuntimeRegistration({
        runtimeId: runtime.runtimeId,
        runtimeKind: runtime.kind,
        runtimeProfileId: runtime.runtimeProfileId,
      });
      const serializeRuntime = runtimeLane.run;
      const contextLoads = new Map<string, Promise<AgentSessionContextUsage | null>>();
      const catalogDirectories = new Map<
        string,
        { readonly scope: RunnerWorkspaceRef; readonly directories: Set<string> }
      >();
      let released = false;
      const approvals = createOpenCodeDesignerApprovals(designerApprovals);

      const requireActive = (): void => {
        if (released) {
          throw new HostOperationError({
            operation: "opencode-live-session.require-active",
            message: `OpenCode runtime '${runtime.runtimeId}' has been released.`,
            details: { runtimeId: runtime.runtimeId },
          });
        }
      };

      const commit = <Value>(
        operation: string,
        mutation: () => AgentSessionLiveAdapterMutation<Value>,
      ): Effect.Effect<Value, HostError> =>
        binding.runMutation(
          stateEffect(
            operation,
            () => {
              requireActive();
              return mutation();
            },
            { runtimeId: runtime.runtimeId },
          ),
        );

      const controls = createOpenCodeSessionControlAdapter({
        runtime,
        connection: prepared.connection,
        state,
        serializeRuntime,
        commit,
        endDesignerApprovals: approvals.end,
      });

      const refreshSnapshots = (
        scope: RunnerWorkspaceRef,
        roots?: AgentSessionAuthorizedRoot[],
      ): Effect.Effect<void, HostError> =>
        Effect.gen(function* () {
          const readStart = state.readStart();
          const readEffect = Effect.tryPromise({
            try: () => prepared.connection.readSessionSources(scope, roots),
            catch: (cause) =>
              toHostOperationError(cause, "opencode-live-session.refresh-snapshots", {
                runtimeId: runtime.runtimeId,
                runnerId: scope.runnerId,
                workspaceId: scope.workspaceId,
              }),
          });
          const read = yield* roots ? serializeRuntime(readEffect) : readEffect;
          yield* serializeRuntime(
            commit("opencode-live-session.commit-refreshed-snapshots", () => ({
              value: undefined,
              changes: state.applySessionSources(scope, read, readStart),
            })),
          );
        });

      const handleSignal = (
        signal: OpencodeSessionRuntimeSignal,
      ): Effect.Effect<void, HostError> => {
        approvals.observe(signal);
        switch (signal.type) {
          case "observation_reset":
            return serializeRuntime(
              commit("opencode-live-session.invalidate-pending", () => {
                state.invalidatePendingRequests();
                return { value: undefined, changes: [] };
              }),
            );
          case "session_source":
            return serializeRuntime(
              commit("opencode-live-session.admit-source", () => ({
                value: undefined,
                changes: state.admitSource(signal.source),
              })),
            );
          case "catalog_invalidated":
          case "runtime_notice":
            return serializeRuntime(
              commit("opencode-live-session.runtime-change", () => ({
                value: undefined,
                changes: toRuntimeSignalChanges(signal, state.listSnapshots(), catalogDirectories),
              })),
            );
          case "context_updated":
            return serializeRuntime(
              commit("opencode-live-session.commit-context", () => ({
                value: undefined,
                changes: state.setContext(signal.externalSessionId, signal.contextUsage),
              })),
            );
          case "goal_updated":
          case "background_updated":
            return serializeRuntime(
              commit(`opencode-live-session.commit-${signal.type}`, () => ({
                value: undefined,
                changes: state.applyReport(signal),
              })),
            );
          case "session_event":
            return serializeRuntime(
              commit("opencode-live-session.commit-transcript-event", () => {
                const ref = state.refForExternalSession(signal.externalSessionId);
                if (!ref) return { value: undefined, changes: [] };
                const stateChanges =
                  signal.provenance === "baseline" ? [] : state.applyEvent(ref, signal.event);
                if (!isAgentSessionTranscriptEventType(signal.event.type)) {
                  return { value: undefined, changes: stateChanges };
                }
                const event = agentSessionTranscriptEventSchema.parse({
                  ...signal.event,
                  sessionRef: ref,
                });
                const change: AgentSessionLiveAdapterChange =
                  signal.provenance === "baseline"
                    ? { type: "transcript_event", event, provenance: "baseline" }
                    : { type: "transcript_event", event };
                return {
                  value: undefined,
                  changes: [...stateChanges, change],
                };
              }),
            );
          case "session_removed":
          case "session_fault":
            return serializeRuntime(
              commit("opencode-live-session.commit-session-signal", () =>
                state.applySessionSignal(signal),
              ),
            );
          case "fault":
            // The route is unavailable from the fault on. Only the sessions of this runtime lose
            // their status; a restart sends it again. The runtime status reports the fault too.
            observer.onObservationLost(signal.message);
            return serializeRuntime(
              commit("opencode-live-session.commit-fault", () => ({
                value: undefined,
                changes: state.listSnapshots().map(({ ref }) => {
                  const change = {
                    type: "fault" as const,
                    runnerId: ref.runnerId,
                    workspaceId: ref.workspaceId,
                    ref,
                    statusUnavailable: true as const,
                    operation: "opencode-live-session.observe-runtime",
                    message: signal.message,
                  };
                  return signal.runtimeOperationFailure
                    ? { ...change, runtimeOperationFailure: signal.runtimeOperationFailure }
                    : change;
                }),
              })),
            ).pipe(
              Effect.flatMap(() =>
                liveSessionLifecycle.releaseRuntime(runtime.runtimeId).pipe(
                  Effect.asVoid,
                  Effect.tapError((cause) =>
                    Effect.sync(() => observer.onCleanupFailed(cause.message)),
                  ),
                ),
              ),
            );
        }
      };

      const loadMissingContext = (
        input: AgentSessionLiveLoadContextInput,
      ): Promise<AgentSessionContextUsage | null> => {
        const readStart = state.readStart();
        const operation = Effect.tryPromise({
          try: () => prepared.connection.loadContextUsage(toLiveSessionRef(input)),
          catch: (cause) =>
            toHostOperationError(cause, "opencode-live-session.load-context", {
              runtimeId: runtime.runtimeId,
              externalSessionId: input.externalSessionId,
            }),
        }).pipe(
          Effect.flatMap((contextUsage) =>
            serializeRuntime(
              commit("opencode-live-session.commit-loaded-context", () =>
                state.applyLoadedContext(input, contextUsage, readStart),
              ),
            ),
          ),
        );
        return Effect.runPromise(operation);
      };

      const releaseAdapter = createOpenCodeAdapterRelease({
        runtimeId: runtime.runtimeId,
        close: () => {
          released = true;
          contextLoads.clear();
          catalogDirectories.clear();
          return approvals.release(state.release());
        },
        releaseNative: () => prepared.release(),
      });

      const queries = createRuntimeQueryAdapter(prepared.queries);
      const loadRuntimeCatalog: typeof queries.loadRuntimeCatalog = (input) =>
        Effect.sync(() => {
          const scope = runnerWorkspaceScopeOf(input);
          const key = runnerWorkspaceKey(scope);
          const entry = catalogDirectories.get(key) ?? { scope, directories: new Set<string>() };
          entry.directories.add(input.workingDirectory);
          catalogDirectories.set(key, entry);
        }).pipe(Effect.andThen(queries.loadRuntimeCatalog(input)));
      const agentAssetsOptions = options?.processEnv
        ? { readEnv: Effect.succeed(options.processEnv) }
        : options?.globalConfigDirectory
          ? { readEnv: Effect.succeed({ OPENCODE_CONFIG_DIR: options.globalConfigDirectory }) }
          : undefined;
      const adapter: AgentSessionRuntimeAdapterPort = {
        agentAssets: createAgentAssets(prepared.connection.agentAssets, agentAssetsOptions),
        sessionImport: createRuntimeSessionImportAdapter({
          ...prepared.sessionImport,
          inspectSession: async (ref) => {
            const source = await prepared.sessionImport.inspectSession(ref);
            return {
              ...source,
              attach: async () => {
                await source.attach();
                await Effect.runPromise(refreshSnapshots(runnerWorkspaceScopeOf(ref)));
              },
            };
          },
        }),
        queries: { ...queries, loadRuntimeCatalog },
        ...unsupportedGeneratedImageOperations,
        resolveGeneratedImageSource: unsupportedGeneratedImageSource,
        supportsSessionControl: true,
        sideChatFork: (source) =>
          sideChatForkFromHistory(source, () =>
            queries.loadSessionHistory({
              ...source,
              runtimeKind: "opencode",
              runtimePolicy: { kind: "opencode" },
            }),
          ),
        binding,
        refreshSnapshots,
        listSnapshots: () =>
          stateEffect("opencode-live-session.list-snapshots", state.listSnapshots, {
            runtimeId: runtime.runtimeId,
          }),
        readSnapshot: (ref) =>
          stateEffect("opencode-live-session.read-snapshot", () => state.readSnapshot(ref), {
            runtimeId: runtime.runtimeId,
            externalSessionId: ref.externalSessionId,
          }),
        loadContext: (input) =>
          Effect.suspend(() => {
            const usage = state.contextUsage(input);
            if (usage) {
              return Effect.succeed(usage);
            }
            const key = liveSessionRefKey(input);
            const existing = contextLoads.get(key);
            if (existing) {
              return Effect.tryPromise({
                try: () => existing,
                catch: (cause) =>
                  toHostOperationError(cause, "opencode-live-session.load-context", {
                    runtimeId: runtime.runtimeId,
                    externalSessionId: input.externalSessionId,
                  }),
              });
            }
            const load = loadMissingContext(input).finally(() => {
              contextLoads.delete(key);
            });
            contextLoads.set(key, load);
            return Effect.tryPromise({
              try: () => load,
              catch: (cause) =>
                toHostOperationError(cause, "opencode-live-session.load-context", {
                  runtimeId: runtime.runtimeId,
                  externalSessionId: input.externalSessionId,
                }),
            });
          }),
        resolvePendingApproval: (input) =>
          stateEffect(
            "opencode-live-session.resolve-pending-approval",
            () => state.resolvePendingApproval(input),
            { runtimeId: runtime.runtimeId, externalSessionId: input.externalSessionId },
          ),
        replyApproval: (input, options) =>
          serializeRuntime(
            stateEffect(
              "opencode-live-session.resolve-approval-route",
              () => {
                const route = state.requirePendingRoute(input, input.requestId, "approval");
                return { route, approvedTools: state.assertApprovalAllowed(route, input.outcome) };
              },
              {
                runtimeId: runtime.runtimeId,
                externalSessionId: input.externalSessionId,
                requestId: input.requestId,
              },
            ).pipe(
              Effect.flatMap(({ route, approvedTools }) => {
                const removeApprovals = approvals.record(route, approvedTools);
                return Effect.tryPromise({
                  try: () => {
                    const request: Parameters<typeof prepared.connection.replyApproval>[0] = {
                      ref: route.ref,
                      nativeRequestId: route.nativeRequestId,
                      outcome: input.outcome,
                      onIssued: options?.onIssued,
                    };
                    if (input.message) request.message = input.message;
                    if (options?.denialSource) request.denialSource = options.denialSource;
                    return prepared.connection.replyApproval(request);
                  },
                  catch: (cause) =>
                    toHostOperationError(cause, "opencode-live-session.reply-approval", {
                      runtimeId: runtime.runtimeId,
                      externalSessionId: input.externalSessionId,
                      requestId: input.requestId,
                    }),
                }).pipe(
                  Effect.onError(() => Effect.sync(removeApprovals)),
                  Effect.flatMap(() =>
                    commit("opencode-live-session.commit-approval-reply", () => ({
                      value: undefined,
                      changes: state.completePendingReply(route),
                    })),
                  ),
                );
              }),
            ),
          ),
        replyQuestion: (input) =>
          serializeRuntime(
            stateEffect(
              "opencode-live-session.resolve-question-route",
              () => state.requirePendingRoute(input, input.requestId, "question"),
              {
                runtimeId: runtime.runtimeId,
                externalSessionId: input.externalSessionId,
                requestId: input.requestId,
              },
            ).pipe(
              Effect.flatMap((route) =>
                Effect.tryPromise({
                  try: () =>
                    prepared.connection.replyQuestion({
                      ref: route.ref,
                      nativeRequestId: route.nativeRequestId,
                      answers: input.answers,
                    }),
                  catch: (cause) =>
                    toHostOperationError(cause, "opencode-live-session.reply-question", {
                      runtimeId: runtime.runtimeId,
                      externalSessionId: input.externalSessionId,
                      requestId: input.requestId,
                    }),
                }).pipe(
                  Effect.flatMap(() =>
                    commit("opencode-live-session.commit-question-reply", () => ({
                      value: undefined,
                      changes: state.completePendingReply(route),
                    })),
                  ),
                ),
              ),
            ),
          ),
        releaseRuntime: () => releaseAdapter,
        ...controls,
      };

      return {
        adapter,
        startForwarding: () =>
          Effect.tryPromise({
            try: () =>
              prepared.startForwarding((signal) => Effect.runPromise(handleSignal(signal))),
            catch: (cause) =>
              toHostOperationError(cause, "opencode-live-session.start-forwarding", {
                runtimeId: runtime.runtimeId,
              }),
          }),
        discard: () => releaseAdapter.pipe(Effect.asVoid),
      } satisfies PreparedOpenCodeLiveSessionAdapter;
    });
};
