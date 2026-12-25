import { readClaudeCurrentFork } from "../claude/claude-agent-sdk-reply-fork";
import {
  createClaudePendingApprovalResolver,
  createClaudePendingInputResolver,
  preAdmissionNextActionOverrides,
} from "./claude-pending-approval-resolution";
import { createClaudeSessionImportAdapter } from "./claude-session-import";
import { withForkedSessionCleanup } from "./forked-session-cleanup";
import { createClaudeRuntimeQueryAdapter } from "./runtime-query-adapter";
import {
  unsupportedGeneratedImageSource,
  unsupportedGeneratedImageOperations,
} from "./generated-image-unsupported";
import {
  agentSessionContextUsageSchema,
  type RunnerWorkspaceRef,
  type RuntimeKind,
} from "@openducktor/contracts";
import {
  AgentSessionResumeError,
  toAgentSessionResumeError,
} from "../../ports/agent-session-resume-error";
import { Effect } from "effect";
import {
  requireRuntimeWorkingDirectory,
  type RuntimeWorkingDirectoryInput,
} from "../../application/runtimes/runtime-working-directory";
import {
  type HostError,
  type HostOperationErrorAggregate,
  toHostOperationError,
} from "../../effect/host-errors";
import { parseAdapterOutput as parseClaudeLiveSessionOutput } from "../../effect/zod-output";
import type {
  AgentSessionLiveAdapterMutation,
  AgentSessionRuntimeAdapterPort,
} from "../../ports/agent-session-live-adapter-port";
import { createClaudeMessageControls } from "./claude-live-session-message-controls";
import { beginClaudeGoalRestore } from "../claude/claude-agent-sdk-goals";
import type { ClaudeLiveEvent, ClaudeSessionContext } from "../claude/claude-agent-sdk-types";
import type {
  ClaudeRuntimeSessionAdapterPreparer,
  CreateClaudeLiveSessionAdapterPreparerInput,
  PreparedClaudeLiveSessionAdapter,
} from "./claude-live-session-adapter-contract";
import {
  createClaudeControlRunner,
  createClaudeProjectionFailureReporter,
} from "./claude-live-session-control-runner";
import { createClaudeLiveSessionEventCoordinator } from "./claude-live-session-event-coordinator";
import {
  requireClaudePolicy,
  stopClaudeBackgroundTask,
  toClaudeContinueInput,
  toClaudeForkInput,
  toClaudeLoadContextInput,
  toClaudeReplyApprovalInput,
  toClaudeReplyQuestionInput,
  toClaudeResumeInput,
  toClaudeSendInput,
  toClaudeStartInput,
  workStartOptionsOf,
} from "./claude-live-session-service-inputs";
import { createClaudeLiveSessionState } from "./claude-live-session-state";
import {
  createEventGuard,
  requireClaudeHostServiceRuntime,
  createClaudeRequiredSession,
} from "./claude-live-session-runtime-guards";
import { toLiveSessionRef } from "./live-session-ref";
import { runnerWorkspaceScopeOf } from "../../application/agent-sessions/runner-workspace-scope";

export { createClaudeAgentSdkEventHub } from "./claude-live-session-event-hub";
export type {
  ClaudeRuntimeSessionAdapterPreparer,
  CreateClaudeLiveSessionAdapterPreparerInput,
} from "./claude-live-session-adapter-contract";

export const createClaudeLiveSessionAdapterPreparer =
  ({
    eventHub,
    liveSessionLifecycle,
    sdkHelpers,
    service,
    sessionStore,
    runtimeServices,
    workingDirectoryDependencies,
  }: CreateClaudeLiveSessionAdapterPreparerInput): ClaudeRuntimeSessionAdapterPreparer =>
  (runtimeInput) =>
    Effect.gen(function* () {
      const runtime = yield* requireClaudeHostServiceRuntime(runtimeInput);
      const state = createClaudeLiveSessionState();
      const binding = liveSessionLifecycle.createRuntimeRegistration({
        runtimeId: runtime.runtimeId,
        runtimeKind: runtime.kind,
        runtimeProfileId: runtime.runtimeProfileId,
      });

      const commit = <Value>(
        operation: string,
        mutation: () => AgentSessionLiveAdapterMutation<Value>,
      ): Effect.Effect<Value, HostError> =>
        binding.runMutation(
          Effect.try({
            try: mutation,
            catch: (cause) =>
              toHostOperationError(cause, operation, { runtimeId: runtime.runtimeId }),
          }),
        );

      const acceptsEvent = createEventGuard(sessionStore);

      const processEvent = (
        session: ClaudeSessionContext,
        event: ClaudeLiveEvent,
      ): Effect.Effect<void, HostError> =>
        commit("claude-live-session.process-event", () => ({
          value: undefined,
          changes: acceptsEvent(session, event, "deliver") ? state.applyEvent(session, event) : [],
        })).pipe(
          Effect.catch((cause) => {
            const failure = toHostOperationError(cause, "claude-live-session.process-event", {
              runtimeId: runtime.runtimeId,
              eventType: event.type,
            });
            return commit("claude-live-session.publish-event-fault", () => ({
              value: undefined,
              changes: [
                {
                  type: "fault",
                  runnerId: session.input.runnerId,
                  workspaceId: session.input.workspaceId,
                  ref: toLiveSessionRef({
                    ...session.input,
                    externalSessionId: session.externalSessionId,
                  }),
                  operation: failure.operation,
                  message: failure.message,
                },
              ],
            })).pipe(Effect.andThen(Effect.fail(failure)));
          }),
        );

      const eventCoordinator = createClaudeLiveSessionEventCoordinator({
        processEvent,
        runtimeId: runtime.runtimeId,
        acceptsEvent,
      });
      const unsubscribe = eventHub.subscribe(runtime.runtimeId, eventCoordinator.enqueueEvent);

      const sessionError =
        (operation: string, externalSessionId: string) =>
        (cause: unknown): HostOperationErrorAggregate =>
          toHostOperationError(cause, operation, {
            runtimeId: runtime.runtimeId,
            externalSessionId,
          });

      const requireSessionContext = createClaudeRequiredSession(sessionStore, runtime.runtimeId);

      const resolvePendingInput = createClaudePendingInputResolver({
        commit,
        runControlMutation: eventCoordinator.runControlMutation,
        requireSessionContext,
        runtimeId: runtime.runtimeId,
        sessionError,
        state,
      });

      // A resume or continuation publishes the restored goal before its summary, so a re-attached
      // session never shows a snapshot without its goal. A retained session reads its transcript
      // before the resume, and a new session reads it while Claude starts. A fork reads it after
      // its summary.
      const restoreGoal =
        (scope: RunnerWorkspaceRef) => (summary: { readonly externalSessionId: string }) =>
          messages.restoreGoal(scope, summary.externalSessionId);
      // `restoreGoal` reports a failed read.
      const readRetainedGoal = (externalSessionId: string) =>
        Effect.promise(async () => {
          const retained = sessionStore.get(externalSessionId);
          if (retained) await beginClaudeGoalRestore(retained).catch(() => {});
        });
      const { runSummary, runTitleUpdate, runClosure } = createClaudeControlRunner({
        runControlMutation: eventCoordinator.runControlMutation,
        runNativeControl: eventCoordinator.runNativeControl,
        runSessionClosure: eventCoordinator.runSessionClosure,
        removeSession: state.removeSession,
        commit,
        applyControlSummary: state.applyControlSummary,
        reportProjectionFailure: createClaudeProjectionFailureReporter({ commit }),
      });

      const requireSessionWorkingDirectory = (
        input: RuntimeWorkingDirectoryInput & { runtimeKind: RuntimeKind },
        operation: string,
      ) =>
        requireClaudePolicy(input.runtimeKind, operation).pipe(
          Effect.flatMap(() => requireRuntimeWorkingDirectory(workingDirectoryDependencies, input)),
        );

      const messages = createClaudeMessageControls({
        commit,
        runControlMutation: eventCoordinator.runControlMutation,
        requireSessionContext,
        send: (input, options) =>
          service
            .sendUserMessage(toClaudeSendInput(input), runtime.runtimeId, options)
            .pipe(
              Effect.mapError(
                sessionError("claude-live-session.send-user-message", input.externalSessionId),
              ),
            ),
        state,
      });

      const adapter: AgentSessionRuntimeAdapterPort = {
        claudeToolCatalog: { load: (input) => service.loadToolCatalog(input) },
        ...runtimeServices,
        sessionImport: createClaudeSessionImportAdapter(
          service,
          runtime.runtimeId,
          (ref, attach) =>
            runSummary(
              "claude-live-session.import",
              runnerWorkspaceScopeOf(ref),
              { externalSessionId: ref.externalSessionId },
              attach,
              { keepActivity: true, provenance: "baseline" },
            ),
          sdkHelpers,
        ),
        queries: createClaudeRuntimeQueryAdapter(service),
        ...unsupportedGeneratedImageOperations,
        resolveGeneratedImageSource: unsupportedGeneratedImageSource,
        supportsSessionControl: true,
        sideChatFork: (source) => {
          if (source.lastCompleted) return Effect.succeed({ forkPoint: source.lastCompleted });
          if (!source.active) return Effect.succeed({});
          return Effect.tryPromise({
            try: () => readClaudeCurrentFork(source, source.acceptedMessageId, sdkHelpers),
            catch: sessionError("claude-live-session.sideChatFork", source.externalSessionId),
          }).pipe(
            Effect.map((cut) => (cut ? { activeForkMessageId: source.acceptedMessageId } : null)),
          );
        },
        binding,
        listSnapshots: () => Effect.sync(() => state.listSnapshots()),
        readSnapshot: (ref) => Effect.succeed(state.readSnapshot(ref)),
        loadContext: (input) =>
          requireSessionWorkingDirectory(input, "load-context").pipe(
            Effect.andThen(eventCoordinator.flush(input.externalSessionId)),
            Effect.andThen(Effect.sync(() => state.contextRevision(input))),
            Effect.flatMap((contextRevision) =>
              service
                .loadSessionContextUsage(toClaudeLoadContextInput(input))
                .pipe(Effect.map((value) => ({ contextRevision, value }))),
            ),
            Effect.flatMap(({ contextRevision, value }) =>
              parseClaudeLiveSessionOutput(
                agentSessionContextUsageSchema.nullable(),
                value,
                "claude-live-session.normalize-context",
              ).pipe(Effect.map((contextUsage) => ({ contextRevision, contextUsage }))),
            ),
            Effect.flatMap(({ contextRevision, contextUsage }) =>
              eventCoordinator
                .flush(input.externalSessionId)
                .pipe(
                  Effect.flatMap(() =>
                    commit("claude-live-session.retain-context", () =>
                      state.applyLoadedContext(input, contextUsage, contextRevision),
                    ),
                  ),
                ),
            ),
          ),
        replyApproval: (input, options) =>
          requireClaudePolicy(input.runtimeKind, "reply-approval").pipe(
            Effect.flatMap(() =>
              resolvePendingInput(
                "claude-live-session.reply-approval",
                input.externalSessionId,
                service.prepareApprovalReply(
                  toClaudeReplyApprovalInput(input),
                  options?.denialSource,
                ),
                options,
              ),
            ),
          ),
        replyQuestion: (input) =>
          requireClaudePolicy(input.runtimeKind, "reply-question").pipe(
            Effect.flatMap(() =>
              resolvePendingInput(
                "claude-live-session.reply-question",
                input.externalSessionId,
                service.prepareQuestionReply(toClaudeReplyQuestionInput(input)),
              ),
            ),
          ),
        allowDeniedAction: (input) =>
          requireSessionWorkingDirectory(input, "allow-denied-action").pipe(
            Effect.andThen(messages.allowDeniedAction(input)),
          ),
        releaseRuntime: () =>
          Effect.suspend(() => {
            if (eventCoordinator.isReleased()) {
              return Effect.succeed([]);
            }
            return eventCoordinator
              .shutdown(
                Effect.gen(function* () {
                  yield* service.stopSessionsForRuntime(runtime.runtimeId).pipe(
                    Effect.mapError((cause) =>
                      toHostOperationError(cause, "claude-live-session.release-runtime", {
                        runtimeId: runtime.runtimeId,
                      }),
                    ),
                  );
                  return state.release();
                }),
              )
              .pipe(
                Effect.tap(() => service.dispose().pipe(Effect.andThen(Effect.sync(unsubscribe)))),
              );
          }),
        resolvePendingApproval: createClaudePendingApprovalResolver(service, state),
        startSession: (input) =>
          requireSessionWorkingDirectory(input, "start-session").pipe(
            Effect.flatMap(() =>
              runSummary(
                "claude-live-session.start-session",
                runnerWorkspaceScopeOf(input),
                { externalSessionId: null },
                (onSessionId) =>
                  service.startSession(
                    {
                      ...toClaudeStartInput(input),
                      ...workStartOptionsOf(input),
                    },
                    runtime.runtimeId,
                    onSessionId,
                  ),
                { sessionScope: input.sessionScope },
              ),
            ),
          ),
        resumeSession: (input) =>
          requireSessionWorkingDirectory(input, "resume-session").pipe(
            Effect.andThen(readRetainedGoal(input.externalSessionId)),
            Effect.flatMap(() =>
              runSummary(
                "claude-live-session.resume-session",
                runnerWorkspaceScopeOf(input),
                { externalSessionId: input.externalSessionId },
                () =>
                  service
                    .resumeSession(
                      {
                        ...toClaudeResumeInput(input),
                        ...workStartOptionsOf(input),
                      },
                      runtime.runtimeId,
                    )
                    .pipe(Effect.tap(restoreGoal(runnerWorkspaceScopeOf(input)))),
                { keepActivity: true },
              ),
            ),
          ),
        continueInterruptedTurn: (input) =>
          Effect.suspend(() => {
            const operation = "claude-live-session.continue-interrupted-turn";
            const sessionRef = toLiveSessionRef(input);
            let continuationAdmitted = false;
            return requireSessionWorkingDirectory(input, "continue-interrupted-turn").pipe(
              Effect.flatMap(() =>
                runSummary(
                  operation,
                  runnerWorkspaceScopeOf(input),
                  { externalSessionId: input.externalSessionId },
                  () =>
                    service
                      .continueInterruptedTurn(
                        {
                          ...toClaudeContinueInput(input),
                          ...workStartOptionsOf(input),
                        },
                        runtime.runtimeId,
                        () => {
                          continuationAdmitted = true;
                        },
                      )
                      .pipe(Effect.tap(restoreGoal(runnerWorkspaceScopeOf(input)))),
                ),
              ),
              Effect.mapError((cause) =>
                continuationAdmitted
                  ? new AgentSessionResumeError({
                      reason: "continuation_failed",
                      nativeOutcome: "accepted",
                      sessionRef,
                      operation,
                      message: `${cause.message} The adapter already accepted the continuation, so the runtime can be working on it.`,
                      nextAction:
                        "Inspect the runtime and this session. Retry Resume only if the turn is still unfinished.",
                      cause,
                    })
                  : toAgentSessionResumeError(
                      cause,
                      sessionRef,
                      operation,
                      preAdmissionNextActionOverrides(cause),
                    ),
              ),
            );
          }),
        forkSession: (input) =>
          requireSessionWorkingDirectory(input, "fork-session").pipe(
            Effect.flatMap(() =>
              withForkedSessionCleanup(input, adapter, (capture) =>
                runSummary(
                  "claude-live-session.fork-session",
                  runnerWorkspaceScopeOf(input),
                  { externalSessionId: null, forkSourceId: input.parentExternalSessionId },
                  (onSessionId) =>
                    service
                      .forkSession(
                        {
                          ...toClaudeForkInput(input),
                          ...(input.activeForkMessageId && {
                            activeForkMessageId: input.activeForkMessageId,
                          }),
                          ...workStartOptionsOf(input),
                        },
                        runtime.runtimeId,
                        onSessionId,
                      )
                      .pipe(Effect.map(capture)),
                  { sessionScope: input.sessionScope },
                ).pipe(Effect.tap(restoreGoal(runnerWorkspaceScopeOf(input)))),
              ),
            ),
          ),
        sendUserMessage: (input, options) =>
          requireSessionWorkingDirectory(input, "send-user-message").pipe(
            Effect.andThen(messages.sendUserMessage(input, options)),
          ),
        controlGoal: (input, options) =>
          requireSessionWorkingDirectory(input, "control-goal").pipe(
            Effect.andThen(messages.controlGoal(input, options)),
          ),
        updateSessionModel: (input) =>
          eventCoordinator.runControlMutation(
            input.externalSessionId,
            service
              .updateSessionModel(input, runtime.runtimeId)
              .pipe(
                Effect.mapError(
                  sessionError("claude-live-session.update-session-model", input.externalSessionId),
                ),
              ),
          ),
        updateSessionTitle: (input) =>
          runTitleUpdate("claude-live-session.update-session-title", input, () =>
            service.updateSessionTitle(input),
          ),
        stopSession: (input) =>
          runClosure(
            "claude-live-session.remove-stopped-session",
            input,
            service
              .stopSession({ ...input, runtimeProfileId: binding.runtimeProfileId })
              .pipe(
                Effect.mapError(
                  sessionError("claude-live-session.stop-session", input.externalSessionId),
                ),
              ),
          ),
        stopBackgroundTask: stopClaudeBackgroundTask(sessionStore),
        releaseSession: (input) =>
          runClosure(
            "claude-live-session.remove-released-session",
            input,
            service
              .releaseSession(input)
              .pipe(
                Effect.mapError(
                  sessionError("claude-live-session.release-session", input.externalSessionId),
                ),
              ),
          ),
      };

      return {
        adapter,
        startForwarding: eventCoordinator.startForwarding,
        discard: () => adapter.releaseRuntime().pipe(Effect.asVoid),
      } satisfies PreparedClaudeLiveSessionAdapter;
    });
