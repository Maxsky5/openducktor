import {
  literalSubagentParts,
  SUBAGENT_PROMPT,
  withModelMentionGuidance,
} from "../subagents/subagent-prompt";
import { createSessionCreationPreparation } from "./session-creation-preparation";
import { createSessionModelPreparation } from "./session-model-preparation";
import type {
  AgentSessionAuthorizedRoot,
  AgentSessionControlSendInput,
  AgentSessionLiveRef,
  AgentSessionScope,
  AgentMessageTarget,
  AgentSessionResumeIntent,
  AgentWorkflowSessionForkInput,
  AgentSessionControlForkInput,
  RunnerWorkspaceRef,
  SideChatDiscardUnused,
  SideChatStart,
  SideChatUpdateTitle,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  type HostError,
  HostOperationError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import { messageAcceptedFailure } from "../../ports/agent-session-send-error";
import type {
  AgentSessionOperationPolicy,
  AgentSessionSendContent,
} from "./agent-session-operation-policy";
import { createTaskWorkflowSessionPolicy } from "./task-workflow-session-policy";
import { resumeAndSaveSession } from "./session-resume";
import type { AgentSessionLiveStateService } from "./agent-session-live-state-service";
import { createSessionOperationOwner } from "./session-operation-owner";
import { deliverWithOwner } from "./session-owner-delivery";
import { resolveOwnedSessionRoot } from "./session-owner-resolution";
import { withSavedRootScope } from "./session-saved-scope";
import { runnerWorkspaceScopeOf } from "./runner-workspace-scope";
import type { createSessionTurnPreparation } from "./session-turn-preparation";
import { hasForegroundTurn } from "./session-foreground-readiness";
import { startupStep, completeStartupSession } from "./session-startup-progress";
import type { SessionGoalRules } from "./session-goal-rules";
import { createSessionGoalCommands } from "./session-goal-commands";
import { sessionGoalCommandOf } from "./session-message-system-command";
import { createSessionCommandReadiness } from "./session-command-readiness";
import { createSessionStop } from "./session-stop";
import type { RuntimeHandoffFactory } from "./runtime-handoff-command";
import type { SessionLaunchSendOptions } from "../../ports/session-launch-runtime-port";

type ObservedSessionCommands = Pick<
  AgentSessionLiveStateService,
  | "allowDeniedAction"
  | "continueInterruptedTurn"
  | "loadContext"
  | "loadSessionDiff"
  | "replyQuestion"
  | "stopBackgroundTask"
>;

export const createAgentSessionCommandService = ({
  repositoryPolicy,
  pauseForStop,
  deliveryOwnsSubmission,
  turnPreparation,
  readSessionRootRefs,
  goalRules,
  createHandoff,
  ...dependencies
}: Omit<Parameters<typeof createTaskWorkflowSessionPolicy>[0], "resolveRoot"> & {
  repositoryPolicy: AgentSessionOperationPolicy;
  pauseForStop: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
  /** Only a new dispatch can resume stopped delegation. Late receipts cannot. */
  onInputIssued?: (ref: AgentSessionLiveRef, kind: "message" | "continuation") => void;
  prepareSubagent?: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
  deliveryOwnsSubmission?: (ref: AgentSessionLiveRef, submissionId: string) => boolean;
  turnPreparation: ReturnType<typeof createSessionTurnPreparation>;
  readSessionRootRefs: (
    scope: RunnerWorkspaceRef,
  ) => Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  goalRules: SessionGoalRules;
  createHandoff?: RuntimeHandoffFactory;
  runtime: Parameters<typeof createTaskWorkflowSessionPolicy>[0]["runtime"] &
    ObservedSessionCommands &
    Pick<
      AgentSessionLiveStateService,
      "read" | "list" | "publishOperation" | "retainOperation" | "controlGoal"
    >;
}) => {
  const { runtime } = dependencies;
  const creation = createSessionCreationPreparation({
    runtime,
    turnPreparation,
    resolveRoot: (ref) => owner.root(ref),
    policyFor: (scope) => policyFor(scope),
  });
  const workflow = createTaskWorkflowSessionPolicy({
    ...dependencies,
    runtime: { ...runtime, ...creation },
    resolveRoot: (ref) => owner.root(ref),
  });
  const policyFor = (scope: AgentSessionScope) =>
    scope.kind === "workflow" ? workflow.forScope(scope) : repositoryPolicy;
  const handoff = createHandoff?.(creation, policyFor, (target, work) =>
    owner.withRootLock(target, work),
  );
  const owner: ReturnType<typeof createSessionOperationOwner> = createSessionOperationOwner({
    resolveRoot: (ref) =>
      Effect.all({
        roots: readSessionRootRefs(runnerWorkspaceScopeOf(ref)),
        sessions: runtime.list(runnerWorkspaceScopeOf(ref)),
      }).pipe(
        Effect.flatMap(({ roots, sessions }) => resolveOwnedSessionRoot({ ref, roots, sessions })),
      ),
    policyFor: (target) => policyFor(target.sessionScope),
    publish: runtime.publishOperation,
    retain: runtime.retainOperation,
    guardWork: handoff?.guardWork,
    deliveryOwnsSubmission,
  });
  const { readAvailableSession, checkPending, requireReadySession } =
    createSessionCommandReadiness(runtime);
  const {
    continuationModel,
    updateSessionModel,
    observe: observeModelUpdate,
    cancel: cancelModelUpdate,
  } = createSessionModelPreparation({
    owner,
    runtime,
    turnPreparation,
    readAvailableSession,
    checkPending,
    policyFor,
  });
  const sideChats = handoff?.sideChats;
  const goals = createSessionGoalCommands({
    goalRules,
    sideChats,
    owner,
    runtime,
    turnPreparation,
    checkPending,
    policyFor,
  });

  /** Runs a command on a session ref, under the policy of the session root. */
  const runScopedCommand = <Input extends AgentSessionLiveRef, A>(
    input: Input,
    operation: string,
    run: (ref: Input) => Effect.Effect<A, HostError>,
  ) =>
    owner.supervise(
      Effect.gen(function* () {
        const root = yield* owner.root(input);
        const ref = withSavedRootScope(input, root);
        return yield* policyFor(root.sessionScope).run(ref, operation, run(ref));
      }),
    );

  return {
    ...runtime,
    handoff,
    sideChats: sideChats && {
      ...sideChats,
      start: (input: SideChatStart) => owner.supervise(sideChats.start(input)),
      discard: (input: SideChatDiscardUnused) => owner.supervise(sideChats.discard(input)),
      updateTitle: (input: SideChatUpdateTitle) => owner.supervise(sideChats.updateTitle(input)),
    },
    runMessageOperation: <A, E>(
      input: AgentMessageTarget,
      effect: Effect.Effect<A, E>,
      submissionId?: string,
    ) => owner.supervise(owner.run(input, "submission", effect, submissionId)),
    shutdownOperations: () => Effect.andThen(handoff?.shutdown() ?? Effect.void, owner.shutdown()),
    observeOperation: (envelope: import("@openducktor/contracts").AgentSessionLiveEnvelope) =>
      Effect.sync(() => {
        observeModelUpdate(envelope);
        handoff?.observe(envelope);
      }).pipe(
        Effect.andThen(
          Effect.forEach(
            envelope.type === "snapshot"
              ? envelope.sessions.map((session) => ({ type: "session_upsert" as const, session }))
              : [envelope],
            (value) => {
              const observation = owner.observe(value);
              return observation
                ? runtime.publishOperation({ type: "session_operation_updated", observation })
                : Effect.void;
            },
            { discard: true },
          ),
        ),
      ),
    forgetRunnerOperations: owner.forgetRunner,
    queueOwnership: owner.queueOwnership,
    commitQueueResume: owner.commit,
    prepareQueueResume: (input: AgentSessionSendContent) =>
      owner.run(
        input,
        "submission",
        Effect.gen(function* () {
          yield* requireReadySession(input);
          yield* policyFor(input.sessionScope).validateRef(input);
        }),
      ),
    prepareSessionCreation: creation,
    policyFor,
    runForkSourceOperation: <A, E, R>(target: AgentMessageTarget, work: Effect.Effect<A, E, R>) =>
      owner.supervise(owner.withRootLock(target, work)),
    runWorkflowForkOperation: <A, E>(
      input: AgentWorkflowSessionForkInput,
      use: (prepared: AgentSessionControlForkInput) => Effect.Effect<A, E>,
    ) =>
      owner.supervise(
        Effect.gen(function* () {
          const source = input;
          return yield* owner.withRootLock(
            source,
            Effect.gen(function* () {
              const accepted = yield* policyFor(input.sessionScope).prepareForkSource(source);
              if (!accepted.model)
                return yield* new HostValidationError({
                  field: "model",
                  message:
                    "The source session has no accepted model settings. Select its model before forking.",
                });
              return yield* use({
                runnerId: input.runnerId,
                workspaceId: input.workspaceId,
                runtimeKind: input.runtimeKind,
                workingDirectory: input.workingDirectory,
                sourceWorkingDirectory: input.workingDirectory,
                parentExternalSessionId: input.externalSessionId,
                sessionScope: input.sessionScope,
                forkPoint: input.forkPoint,
                model: accepted.model,
                systemPrompt: "",
              });
            }),
          );
        }),
      ),
    startSession: (input: Parameters<typeof runtime.startSession>[0]) =>
      owner.supervise(creation.startSession(input)),
    startWorkflowSession: (input: Parameters<typeof workflow.startWorkflowSession>[0]) =>
      owner.supervise(
        completeStartupSession(workflow.startWorkflowSession(input), input.workspaceId),
      ),
    forkSession: (input: Parameters<typeof workflow.forkSession>[0]) =>
      owner.supervise(
        Effect.gen(function* () {
          if (!input.workingDirectory)
            return yield* new HostValidationError({
              field: "workingDirectory",
              message: "Select the owned checkout before forking.",
            });
          const parent = {
            runnerId: input.runnerId,
            workspaceId: input.workspaceId,
            runtimeKind: input.runtimeKind,
            workingDirectory: input.workingDirectory,
            externalSessionId: input.parentExternalSessionId,
          };
          const root = yield* owner.root(parent);
          const work = workflow.forkSession({
            ...input,
            workStartGuard: owner.captureGuard(parent),
          });
          return yield* completeStartupSession(
            root.sessionScope.kind === "repository"
              ? policyFor(root.sessionScope).run(parent, "fork session", work)
              : work,
            input.workspaceId,
          );
        }),
      ),
    loadContext: (input: Parameters<typeof runtime.loadContext>[0]) =>
      owner.runContextRead(
        input,
        repositoryPolicy.run(
          input,
          "load session context",
          owner
            .root(input)
            .pipe(Effect.flatMap((root) => runtime.loadContext(withSavedRootScope(input, root)))),
        ),
      ),
    loadSessionDiff: (input: Parameters<typeof runtime.loadSessionDiff>[0]) =>
      repositoryPolicy.run(
        input,
        "load session diff",
        owner.root(input).pipe(Effect.andThen(runtime.loadSessionDiff(input))),
      ),
    replyQuestion: (input: Parameters<typeof runtime.replyQuestion>[0]) =>
      runScopedCommand(input, "reply to question", runtime.replyQuestion),
    allowDeniedAction: (input: Parameters<typeof runtime.allowDeniedAction>[0]) =>
      runScopedCommand(input, "allow denied action", runtime.allowDeniedAction),
    stopSession: createSessionStop({
      owner,
      cancelModelUpdate,
      pauseForStop,
      stopRuntime: (ref) => runtime.stopSession(ref),
    }),
    stopBackgroundTask: (input: Parameters<typeof runtime.stopBackgroundTask>[0]) =>
      runScopedCommand(input, "stop background task", runtime.stopBackgroundTask),
    releaseSession: (input: Parameters<typeof runtime.releaseSession>[0]) =>
      repositoryPolicy.run(input, "release session", runtime.releaseSession(input)),
    resumeSession: (
      input: AgentSessionResumeIntent & import("@openducktor/core").AgentWorkStartOptions,
    ) =>
      Effect.gen(function* () {
        const ref = input;
        const policy = policyFor(input.sessionScope);
        const continuesTurn = input.resumeMode === "continue_interrupted_turn";
        return yield* owner.run(
          ref,
          continuesTurn ? "continue" : "reattach",
          completeStartupSession(
            Effect.gen(function* () {
              const live = yield* continuesTurn ? checkPending(ref) : readAvailableSession(ref);
              const prepared = yield* policy.prepareResume(ref);
              let model = prepared.input.model;
              const root = yield* owner.root(ref);
              const delegated = root.sessionScope.subagent;
              if (delegated && dependencies.prepareSubagent)
                yield* dependencies.prepareSubagent(ref);
              let systemPrompt = delegated ? SUBAGENT_PROMPT : prepared.input.systemPrompt;
              if (continuesTurn) {
                model =
                  (yield* continuationModel(
                    prepared.input,
                    live.type === "live" ? live.session : undefined,
                  )) ?? undefined;
                if (!delegated)
                  systemPrompt = (yield* turnPreparation.context(ref)) ?? systemPrompt;
              }
              const runtimeInput = {
                ...prepared.input,
                ...(delegated && { sessionScope: root.sessionScope, delegation: delegated }),
                model,
                systemPrompt,
              };
              if (continuesTurn) {
                const { resumeMode: _resumeMode, ...continuationInput } = runtimeInput;
                const options = yield* owner.options();
                yield* Effect.try({
                  try: () => options.assertCurrent?.(),
                  catch: (cause) => toHostOperationError(cause, "session.continue"),
                });
                yield* checkPending(ref);
                const continued = yield* runtime.continueInterruptedTurn({
                  ...continuationInput,
                  workStartGuard: options.assertCurrent
                    ? { assertCurrent: options.assertCurrent }
                    : undefined,
                  onWorkIssued: () => {
                    options.onSent();
                    dependencies.onInputIssued?.(ref, "continuation");
                  },
                  onWorkAccepted: options.onAccepted,
                });
                yield* owner.controlAccepted();
                if (prepared.saveContinued) yield* prepared.saveContinued();
                return continued;
              }
              const resumeOptions = yield* owner.options("reattach");
              return yield* resumeAndSaveSession({
                ref,
                resume: startupStep(
                  { id: "prepare", label: "Resume session" },
                  runtime.resumeSession({
                    ...runtimeInput,
                    workStartGuard: resumeOptions.assertCurrent
                      ? { assertCurrent: resumeOptions.assertCurrent }
                      : undefined,
                    onWorkIssued: resumeOptions.onSent,
                    onWorkAccepted: resumeOptions.onAccepted,
                  }),
                ),
                save: prepared.save,
                release: runtime.releaseSession,
              }).pipe(
                Effect.tap(() => owner.reattached()),
                Effect.map(({ session }) => session),
              );
            }),
            input.workspaceId,
          ),
          undefined,
          input.workStartGuard?.assertCurrent,
        );
      }),
    prepareUserMessage: (input: AgentSessionSendContent) =>
      Effect.gen(function* () {
        const ref = input;
        const policy = policyFor(input.sessionScope);
        return yield* owner.run(
          ref,
          "submission",
          Effect.gen(function* () {
            yield* requireReadySession(ref);
            const prepared = yield* policy.prepareSend(ref);
            const root = yield* owner.root(ref);
            if (root.sessionScope.subagent) {
              if (dependencies.prepareSubagent) yield* dependencies.prepareSubagent(ref);
              return { ...prepared, parts: yield* literalSubagentParts(prepared.parts) };
            }
            const goalCommand = yield* sessionGoalCommandOf(prepared.parts);
            if (goalCommand) yield* goals.requireAllowed(ref, goalCommand, root);
            return prepared;
          }),
          input.submissionId,
        );
      }),
    sendUserMessage: (input: AgentSessionControlSendInput, options?: SessionLaunchSendOptions) =>
      Effect.gen(function* () {
        const ref = input;
        const policy = policyFor(input.sessionScope);
        return yield* owner.run(
          ref,
          "submission",
          Effect.gen(function* () {
            const noticeDelivery = options?.notice ? input.delivery : undefined;
            const live = yield* requireReadySession(ref, noticeDelivery);
            const steering =
              input.delivery === "steer" && live.type === "live" && hasForegroundTurn(live.session);
            if (input.delivery === "steer" && !steering)
              return yield* new HostOperationError({
                operation: "session.steer",
                message:
                  "The running turn ended before steering. Send a new message with current context.",
              });
            const root = yield* owner.root(ref);
            const delegated = root.sessionScope.subagent;
            const content = yield* policy.prepareSend(ref);
            if (delegated) content.parts = yield* literalSubagentParts(content.parts);
            if (!steering && !delegated) yield* policy.prepareDelivery(content);
            const goalCommand =
              delegated || options?.notice ? null : yield* sessionGoalCommandOf(content.parts);
            if (goalCommand) return yield* goals.send(content, goalCommand, steering, options);
            let systemPrompt: string | undefined;
            if (!steering) {
              systemPrompt = delegated
                ? SUBAGENT_PROMPT
                : ((yield* turnPreparation.context(ref)) ?? content.systemPrompt);
              if (!delegated && !options?.notice && ref.sessionScope.kind === "repository")
                systemPrompt = withModelMentionGuidance(systemPrompt, content.parts);
            }
            const current = yield* checkPending(ref, noticeDelivery);
            if (steering && (current.type !== "live" || !hasForegroundTurn(current.session)))
              return yield* new HostOperationError({
                operation: "session.steer",
                message:
                  "The running turn ended before steering. Send a new message with current context.",
              });
            const request: AgentSessionControlSendInput & { notice?: true } = {
              ...content,
              ...(delegated && { sessionScope: root.sessionScope }),
              ...(options?.notice && { notice: true }),
              delivery: steering ? ("steer" as const) : ("new_turn" as const),
              systemPrompt,
            };
            if (delegated || options?.notice) request.resolvedQuestionRequestIds = [];
            else if (ref.sessionScope.kind === "workflow" && !steering && current.type === "live") {
              const questionIds = current.session.pendingQuestions
                .filter((question) => question.blocking === false)
                .map((question) => question.requestId);
              if (questionIds.length > 0) request.resolvedQuestionRequestIds = questionIds;
            }
            const accepted = yield* deliverWithOwner(
              owner,
              ref,
              (guard) =>
                sideChats && !delegated && !options?.notice
                  ? sideChats.send(request, (prepared) => runtime.sendUserMessage(prepared, guard))
                  : runtime.sendUserMessage(request, guard),
              () => {
                options?.onSent?.();
                if (!options?.notice) dependencies.onInputIssued?.(ref, "message");
              },
            );
            if (accepted.type === "command_accepted") return accepted;
            yield* policy
              .recordAcceptedMessage(ref, accepted)
              .pipe(Effect.mapError(messageAcceptedFailure(ref, accepted, "record_message")));
            return accepted;
          }),
          input.submissionId,
          options?.assertCurrent,
        );
      }),
    applyGoalAction: goals.applyAction,
    updateSessionModel,
  };
};
