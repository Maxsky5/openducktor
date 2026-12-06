import { createCodexSessionImportAdapter } from "./codex-session-import";
import { withForkedSessionCleanup } from "./forked-session-cleanup";
import { createCodexControlPolicyBinder } from "./codex-control-policy";
import { createCodexRuntimeTransport } from "./codex-runtime-transport";
import { createRuntimeQueryAdapter } from "./runtime-query-adapter";
import { createCodexImageOperations } from "./codex-image-operations";
import { createCodexTextGeneration } from "./codex-text-generation";
import { createCodexAgentAssets } from "../agent-assets/codex-agent-asset-behavior";
import { createCodexImageSettlement } from "./codex-live-session-images";
import { createCodexSessionStops } from "./codex-live-session-stops";
import { toAgentSessionResumeError } from "../../ports/agent-session-resume-error";
import {
  CodexAppServerAdapter,
  CodexQuestionHistory,
  type CodexAppServerAdapterOptions,
  type CodexLiveSessionMutation,
} from "@openducktor/adapters-codex-app-server";
import {
  type AgentSessionLiveRef,
  type AgentSessionAuthorizedRoot,
  acceptedAgentUserMessageSchema,
  agentSessionLiveLoadContextResultSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  errorMessage,
  HostOperationError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { HostError, HostOperationErrorAggregate } from "../../effect/host-errors";
import { parseAdapterOutput as parseCodexLiveSessionOutput } from "../../effect/zod-output";
import type { AgentSessionRuntimeAdapterPort } from "../../ports/agent-session-live-adapter-port";
import type { CodexAppServerRespondInput } from "../../ports/codex-app-server-port";
import type {
  CodexLiveSessionAdapterPreparer,
  CodexSessionController,
  CreateCodexLiveSessionAdapterPreparerInput,
  PreparedCodexLiveSessionAdapter,
} from "./codex-live-session-adapter-contract";
import { createCodexLiveSessionEventHub } from "./codex-live-session-event-hub";
import { createCodexControlRunner } from "./codex-live-session-control-runner";
import { createCodexGoalControls } from "./codex-live-session-goals";
import {
  publishAcceptedCodexMessage,
  refreshAfterAcceptedCodexMessage,
  toCodexMessageSendError,
} from "./codex-live-session-acceptance";
import { toCodexForkRequest, toCodexSendRequest } from "./codex-live-session-inputs";
import { createCodexLiveSessionProjection } from "./codex-live-session-projection";
import { createCodexApprovalControls } from "./codex-live-session-approvals";
import { requireCodexStdioRuntime } from "./codex-live-session-runtime-guards";
import { toLiveSessionRef } from "./live-session-ref";
export type {
  CodexLiveSessionAdapterPreparer,
  CreateCodexLiveSessionAdapterPreparerInput,
  PreparedCodexLiveSessionAdapter,
};

const defaultCreateController = (options: CodexAppServerAdapterOptions): CodexSessionController =>
  new CodexAppServerAdapter(options);

export const createCodexLiveSessionAdapterPreparer = ({
  directoriesMatch,
  liveSessionLifecycle,
  codexAppServer,
  onBackgroundFailure,
  resolveRuntimePolicy,
  resolveWorkflowRolePolicy,
  resolveMcpServerConfig,
  prepareImageGenerations,
  readRuntimeVersion,
  createController = defaultCreateController,
  readEnv,
}: CreateCodexLiveSessionAdapterPreparerInput): CodexLiveSessionAdapterPreparer => {
  const questionHistory = new CodexQuestionHistory();

  return (runtimeInput) =>
    Effect.gen(function* () {
      const runtime = yield* requireCodexStdioRuntime(runtimeInput);
      const eventHub = createCodexLiveSessionEventHub(runtime.runtimeId);
      const projection = createCodexLiveSessionProjection({
        runtime,
        liveSessionLifecycle,
      });

      const controller = yield* Effect.try({
        try: () =>
          createController({
            directoriesMatch: (left, right) => Effect.runPromise(directoriesMatch(left, right)),
            questionHistory,
            prepareImageGenerations,
            readRuntimeVersion,
            resolveWorkflowRolePolicy,
            runtime,
            // Effect.runPromise rejects with the typed failure.
            resolveManagedMcpServer: (repoPath, workspaceId) =>
              Effect.runPromise(resolveMcpServerConfig(repoPath, workspaceId)),
            transportFactory: (runtimeId) => createCodexRuntimeTransport(codexAppServer, runtimeId),
            subscribeEvents: (runtimeId, listener) => eventHub.subscribe(runtimeId, listener),
            respondServerRequest: (runtimeId, requestId, result, error, onIssued) => {
              const response: CodexAppServerRespondInput = { runtimeId, requestId };
              if (onIssued) response.onIssued = onIssued;
              if (result !== undefined) {
                response.result = result;
              }
              if (error !== undefined) {
                response.error = error;
              }
              return Effect.runPromise(codexAppServer.respond(response));
            },
            onRuntimeEventQueueFailure: ({ runtimeId, error }) => {
              // Keep the original failure as the cause, also when it is already a host error.
              Effect.runFork(
                onBackgroundFailure(
                  new HostOperationError({
                    operation: "codex-live-session.forward-mutation",
                    message: errorMessage(error),
                    cause: error,
                    details: { runtimeId },
                  }),
                ),
              );
              return undefined;
            },
            onLiveSessionMutation: projection.enqueueMutation,
          }),
        catch: (cause) =>
          toHostOperationError(cause, "codex-live-session.create-controller", {
            runtimeId: runtime.runtimeId,
          }),
      });

      yield* Effect.tryPromise({
        try: () => controller.prepareRuntime(runtime.runtimeId),
        catch: (cause) =>
          toHostOperationError(cause, "codex-live-session.prepare-runtime", {
            runtimeId: runtime.runtimeId,
          }),
      });

      const refreshProjection = (
        transcriptEvents: CodexLiveSessionMutation["transcriptEvents"] = [],
        admittedRoot?: AgentSessionAuthorizedRoot,
      ) =>
        projection.applyMutation(
          {
            runtimeId: runtime.runtimeId,
            snapshotMode: "full",
            snapshots: controller.listLiveSessionSnapshots(runtime.runtimeId),
            transcriptEvents,
            catalogInvalidated: false,
          },
          admittedRoot,
        );

      const reportProjectionFailure = (ref: AgentSessionLiveRef, failure: HostError) =>
        projection.applyMutation({
          runtimeId: runtime.runtimeId,
          snapshotMode: "full",
          snapshots: controller.listLiveSessionSnapshots(runtime.runtimeId),
          transcriptEvents: [],
          catalogInvalidated: false,
          fault: failure.message,
          faultRef: ref,
        });

      const { runSummary, runTitleUpdate } = createCodexControlRunner({
        runtimeId: runtime.runtimeId,
        controller,
        refreshProjection: (admittedRoot) => refreshProjection([], admittedRoot),
        reportProjectionFailure,
      });

      const images = createCodexImageSettlement(controller, runtime.runtimeId, refreshProjection);
      const releaseRuntime = (): Effect.Effect<ReadonlyArray<AgentSessionLiveRef>, HostError> =>
        projection.releaseRuntime(() => controller.releaseRuntime(runtime.runtimeId));
      const bindControlPolicy = createCodexControlPolicyBinder(
        runtime.runtimeId,
        resolveRuntimePolicy,
      );

      const sessionError =
        (operation: string, externalSessionId: string) =>
        (cause: unknown): HostOperationErrorAggregate =>
          toHostOperationError(cause, operation, {
            runtimeId: runtime.runtimeId,
            externalSessionId,
          });
      const { finishSession, stopBackgroundTask } = createCodexSessionStops({
        controller,
        settleSession: images.settleSession,
        refreshProjection: () => refreshProjection(),
        sessionError,
      });
      // A failure after Codex admitted the message keeps the message accepted.
      const messageError = (operation: string, input: AgentSessionLiveRef) => (cause: unknown) =>
        toCodexMessageSendError(cause, toLiveSessionRef(input)) ??
        sessionError(operation, input.externalSessionId)(cause);
      const goals = createCodexGoalControls({
        controller,
        refreshProjection,
        sessionError,
        messageError,
        stopTarget: { codexAppServer, directoriesMatch, runtimeId: runtime.runtimeId },
      });
      const queries = createRuntimeQueryAdapter(controller, controller);
      const loadRuntimeCatalog: typeof queries.loadRuntimeCatalog = (input) => {
        projection.recordCatalogRepository(input.repoPath);
        return queries.loadRuntimeCatalog(input);
      };
      const adapter: AgentSessionRuntimeAdapterPort = {
        sessionImport: createCodexSessionImportAdapter(
          controller,
          runtime.runtimeId,
          resolveRuntimePolicy,
          refreshProjection,
        ),
        queries: { ...queries, loadRuntimeCatalog },
        textGeneration: createCodexTextGeneration(controller, runtime.runtimeId),
        agentAssets: createCodexAgentAssets({ controller, runtimeId: runtime.runtimeId, readEnv }),
        ...createCodexImageOperations(controller, sessionError),
        supportsSessionControl: true,
        binding: projection.binding,
        listSnapshots: projection.listSnapshots,
        readSnapshot: projection.readSnapshot,
        loadContext: (input) =>
          input.handoffModelId
            ? Effect.tryPromise({
                try: async () => {
                  const contextWindow = input.handoffModelId
                    ? await controller.loadHandoffContextWindow?.(input, input.handoffModelId)
                    : undefined;
                  return contextWindow ? { totalTokens: 0, contextWindow } : null;
                },
                catch: sessionError("codex-live-session.handoff-context", input.externalSessionId),
              })
            : Effect.gen(function* () {
                const hasSnapshot = projection.hasSnapshot(input);
                const usage = hasSnapshot
                  ? yield* Effect.tryPromise({
                      try: () =>
                        controller.loadLiveSessionContextUsage({
                          runtimeId: runtime.runtimeId,
                          externalSessionId: input.externalSessionId,
                        }),
                      catch: sessionError(
                        "codex-live-session.load-context",
                        input.externalSessionId,
                      ),
                    })
                  : yield* Effect.gen(function* () {
                      const sessionScope = input.sessionScope;
                      if (sessionScope === undefined) {
                        return yield* Effect.fail(
                          new HostValidationError({
                            field: "sessionScope",
                            message:
                              "Loading an unloaded Codex session context requires session scope.",
                            details: {
                              runtimeId: runtime.runtimeId,
                              externalSessionId: input.externalSessionId,
                            },
                          }),
                        );
                      }
                      const policy = yield* resolveRuntimePolicy({ ...input, sessionScope });
                      return yield* Effect.tryPromise({
                        try: () =>
                          controller.loadSessionContextUsage({
                            repoPath: input.repoPath,
                            runtimeKind: "codex",
                            workingDirectory: input.workingDirectory,
                            externalSessionId: input.externalSessionId,
                            sessionScope,
                            runtimePolicy: { kind: "codex", policy },
                          }),
                        catch: sessionError(
                          "codex-live-session.load-persisted-context",
                          input.externalSessionId,
                        ),
                      });
                    });
                const normalized = yield* parseCodexLiveSessionOutput(
                  agentSessionLiveLoadContextResultSchema,
                  usage,
                  "codex-live-session.normalize-context",
                );
                yield* refreshProjection();
                return normalized;
              }),
        loadSessionDiff: (input) => {
          const request: Parameters<typeof controller.loadSessionDiff>[0] = {
            repoPath: input.repoPath,
            runtimeKind: input.runtimeKind,
            workingDirectory: input.workingDirectory,
            externalSessionId: input.externalSessionId,
          };
          if (input.runtimeHistoryAnchor !== undefined) {
            request.runtimeHistoryAnchor = input.runtimeHistoryAnchor;
          }
          return Effect.tryPromise({
            try: () => controller.loadSessionDiff(request),
            catch: sessionError("codex-live-session.load-diff", input.externalSessionId),
          });
        },
        resolvePendingApproval: (input) =>
          Effect.try({
            try: () =>
              controller.resolvePendingApproval({ ...input, runtimeId: runtime.runtimeId }),
            catch: sessionError(
              "codex-live-session.resolve-pending-approval",
              input.externalSessionId,
            ),
          }),
        ...createCodexApprovalControls({
          runtimeId: runtime.runtimeId,
          controller,
          refreshProjection,
          sessionError,
        }),
        replyQuestion: (input) =>
          input.blocking === false
            ? (input.sessionScope === undefined
                ? Effect.fail(
                    new HostValidationError({
                      field: "sessionScope",
                      message: "A background Codex question reply requires session scope.",
                    }),
                  )
                : bindControlPolicy(
                    { ...input, sessionScope: input.sessionScope, runtimeKind: "codex" as const },
                    "reply-background-question",
                    input.externalSessionId,
                  )
              ).pipe(
                Effect.flatMap((boundInput) =>
                  Effect.tryPromise({
                    try: () => controller.replyQuestion(boundInput),
                    catch: messageError("codex-live-session.reply-background-question", input),
                  }),
                ),
                Effect.flatMap((event) =>
                  parseCodexLiveSessionOutput(
                    acceptedAgentUserMessageSchema,
                    event,
                    "codex-live-session.normalize-background-question-reply",
                  ),
                ),
                Effect.flatMap((event) =>
                  refreshAfterAcceptedCodexMessage(
                    event,
                    toLiveSessionRef(input),
                    refreshProjection,
                  ).pipe(Effect.asVoid),
                ),
              )
            : Effect.tryPromise({
                try: () =>
                  controller.replyLiveQuestion({
                    runtimeId: runtime.runtimeId,
                    externalSessionId: input.externalSessionId,
                    requestId: input.requestId,
                    answers: input.answers,
                  }),
                catch: sessionError("codex-live-session.reply-question", input.externalSessionId),
              }).pipe(
                Effect.flatMap((event) =>
                  refreshProjection([{ ...event, sessionRef: toLiveSessionRef(input) }]),
                ),
              ),
        settleRuntimeTranscript: images.settleRuntimeTranscript,
        releaseRuntime,
        startSession: (input) =>
          bindControlPolicy(input, "start-session", null).pipe(
            Effect.flatMap((boundInput) => {
              const { model, ...requiredInput } = boundInput;
              const request: Parameters<typeof controller.startSession>[0] = requiredInput;
              if (model !== undefined) {
                request.model = model;
              }
              return runSummary(
                "codex-live-session.start-session",
                () => controller.startSession(request),
                input,
              );
            }),
          ),
        resumeSession: (input) =>
          bindControlPolicy(input, "resume-session", input.externalSessionId).pipe(
            Effect.flatMap((boundInput) => {
              // Codex restores settings from its native thread.
              const { model: _model, systemPrompt, ...requiredInput } = boundInput;
              const request: Parameters<typeof controller.resumeSession>[0] = requiredInput;
              if (systemPrompt !== undefined) {
                request.systemPrompt = systemPrompt;
              }
              return runSummary("codex-live-session.resume-session", () =>
                controller.resumeSession(request),
              );
            }),
          ),
        continueInterruptedTurn: (input) =>
          bindControlPolicy(input, "continue-interrupted-turn", input.externalSessionId).pipe(
            Effect.flatMap((boundInput) => {
              const { model, systemPrompt, ...requiredInput } = boundInput;
              const request: Parameters<typeof controller.continueInterruptedTurn>[0] =
                requiredInput;
              if (model !== undefined) {
                request.model = model;
              }
              if (systemPrompt !== undefined) {
                request.systemPrompt = systemPrompt;
              }
              return runSummary("codex-live-session.continue-interrupted-turn", () =>
                controller.continueInterruptedTurn(request),
              );
            }),
            Effect.mapError((cause) =>
              toAgentSessionResumeError(
                cause,
                toLiveSessionRef(input),
                "codex-live-session.continue-interrupted-turn",
              ),
            ),
          ),
        forkSession: (input) =>
          bindControlPolicy(input, "fork-session", null).pipe(
            Effect.flatMap((boundInput) => {
              const request = toCodexForkRequest(boundInput);
              return withForkedSessionCleanup(input, adapter, (capture) =>
                runSummary(
                  "codex-live-session.fork-session",
                  () => controller.forkSession(request).then(capture),
                  input,
                ),
              );
            }),
          ),
        sendUserMessage: (input, options) =>
          bindControlPolicy(input, "send-user-message", input.externalSessionId).pipe(
            Effect.flatMap((boundInput) => {
              const request = toCodexSendRequest(boundInput);
              return Effect.tryPromise({
                try: () => controller.sendUserMessage(request, options),
                catch: messageError("codex-live-session.send-user-message", input),
              });
            }),
            Effect.flatMap((value) =>
              parseCodexLiveSessionOutput(
                acceptedAgentUserMessageSchema,
                value,
                "codex-live-session.normalize-user-message",
              ),
            ),
            Effect.flatMap((value) =>
              publishAcceptedCodexMessage(value, toLiveSessionRef(input), refreshProjection),
            ),
          ),
        controlGoal: goals.controlGoal,
        updateSessionModel: (input) =>
          Effect.tryPromise({
            try: async () => {
              const policy = await Effect.runPromise(resolveRuntimePolicy(input));
              return controller.updateSessionModel(input, {
                repoPath: input.repoPath,
                runtimeKind: "codex",
                workingDirectory: input.workingDirectory,
                externalSessionId: input.externalSessionId,
                runtimePolicy: { kind: "codex", policy },
              });
            },
            catch: sessionError("codex-live-session.update-session-model", input.externalSessionId),
          }).pipe(Effect.tap(() => refreshProjection())),
        updateSessionTitle: (input) =>
          runTitleUpdate("codex-live-session.update-session-title", toLiveSessionRef(input), () =>
            controller.updateSessionTitle(input),
          ),
        stopSession: (input) =>
          goals.stopTurn(input).pipe(Effect.flatMap(() => finishSession(input, "stop"))),
        stopBackgroundTask,
        releaseSession: (input) => finishSession(input, "release"),
      };

      return {
        adapter,
        emitRuntimeEvent: eventHub.emit,
        startForwarding: projection.startForwarding,
        discard: () => releaseRuntime().pipe(Effect.asVoid),
      } satisfies PreparedCodexLiveSessionAdapter;
    });
};
