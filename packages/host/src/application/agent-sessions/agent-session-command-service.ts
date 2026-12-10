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
import type { createSessionTurnPreparation } from "./session-turn-preparation";
import { hasForegroundTurn } from "./session-foreground-readiness";
import { startupStep, completeStartupSession } from "./session-startup-progress";
import type { SessionGoalRules } from "./session-goal-rules";
import { createSessionGoalCommands } from "./session-goal-commands";
import { sessionGoalCommandOf } from "./session-message-system-command";
import { createSessionCommandReadiness } from "./session-command-readiness";
import type { RuntimeHandoffFactory } from "./runtime-handoff-command";
import type { SessionLaunchSendOptions } from "../../ports/session-launch-runtime-port";

type ObservedSessionCommands = Pick<
  AgentSessionLiveStateService,
  | "allowDeniedAction"
  | "continueInterruptedTurn"
  | "loadContext"
  | "loadSessionDiff"
  | "replyApproval"
  | "replyQuestion"
  | "stopBackgroundTask"
>;

export const createAgentSessionCommandService = ({
  repositoryPolicy,
  pauseForStop,
  turnPreparation,
  readSessionRootRefs,
  approvalPolicy,
  goalRules,
  createHandoff,
  ...dependencies
}: Omit<Parameters<typeof createTaskWorkflowSessionPolicy>[0], "resolveRoot"> & {
  repositoryPolicy: AgentSessionOperationPolicy;
  pauseForStop: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
  turnPreparation: ReturnType<typeof createSessionTurnPreparation>;
  readSessionRootRefs: (repoPath: string) => Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  approvalPolicy: Pick<
    ReturnType<typeof import("./host-approval-policy").createHostApprovalPolicy>,
    "reply"
  >;
  goalRules: SessionGoalRules;
  createHandoff?: RuntimeHandoffFactory;
  runtime: Parameters<typeof createTaskWorkflowSessionPolicy>[0]["runtime"] &
    ObservedSessionCommands &
    Pick<
      AgentSessionLiveStateService,
      "read" | "list" | "publishOperation" | "retainOperation" | "controlGoal"
    >;
}) => {
  const { runtime, canonicalizeRepoPath } = dependencies;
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
        roots: readSessionRootRefs(ref.repoPath),
        sessions: runtime.list({ repoPath: ref.repoPath }),
      }).pipe(
        Effect.flatMap(({ roots, sessions }) => resolveOwnedSessionRoot({ ref, roots, sessions })),
      ),
    policyFor: (target) => policyFor(target.sessionScope),
    publish: runtime.publishOperation,
    retain: runtime.retainOperation,
    guardWork: handoff?.guardWork,
  });
  const { readAvailableSession, checkPending, requireReadySession } =
    createSessionCommandReadiness(runtime);
  const {
    continuationModel,
    updateModel,
    waitUntilReady,
    observe: observeModelUpdate,
    cancel: cancelModelUpdate,
  } = createSessionModelPreparation({
    owner,
    runtime,
    turnPreparation,
  });
  const goals = createSessionGoalCommands({
    goalRules,
    owner,
    runtime,
    turnPreparation,
    checkPending,
    canonicalizeRepoPath,
    policyFor,
  });

  /** Runs a command on a canonical session ref, under the policy of the session root. */
  const runScopedCommand = <Input extends AgentSessionLiveRef, A>(
    input: Input,
    operation: string,
    run: (ref: Input) => Effect.Effect<A, HostError>,
  ) =>
    owner.supervise(
      Effect.gen(function* () {
        const repoPath = yield* canonicalizeRepoPath(input.repoPath);
        const root = yield* owner.root({ ...input, repoPath });
        const ref = withSavedRootScope({ ...input, repoPath }, root);
        return yield* policyFor(root.sessionScope).run(ref, operation, run(ref));
      }),
    );

  return {
    ...runtime,
    handoff,
    runMessageOperation: <A, E>(
      input: AgentMessageTarget,
      effect: Effect.Effect<A, E>,
      submissionId?: string,
    ) =>
      owner.supervise(
        Effect.gen(function* () {
          const repoPath = yield* canonicalizeRepoPath(input.repoPath);
          return yield* owner.run({ ...input, repoPath }, "submission", effect, submissionId);
        }),
      ),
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
    runForkSourceOperation: <A, E, R>(target: AgentMessageTarget, work: Effect.Effect<A, E, R>) =>
      owner.supervise(owner.withRootLock(target, work)),
    runWorkflowForkOperation: <A, E>(
      input: AgentWorkflowSessionForkInput,
      use: (prepared: AgentSessionControlForkInput) => Effect.Effect<A, E>,
    ) =>
      owner.supervise(
        Effect.gen(function* () {
          const repoPath = yield* canonicalizeRepoPath(input.repoPath);
          const source = { ...input, repoPath };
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
                repoPath,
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
      owner.supervise(completeStartupSession(workflow.startWorkflowSession(input), input.repoPath)),
    forkSession: (input: Parameters<typeof workflow.forkSession>[0]) =>
      owner.supervise(
        Effect.gen(function* () {
          const repoPath = yield* canonicalizeRepoPath(input.repoPath);
          if (!input.workingDirectory)
            return yield* new HostValidationError({
              field: "workingDirectory",
              message: "Select the owned checkout before forking.",
            });
          const parent = {
            repoPath,
            runtimeKind: input.runtimeKind,
            workingDirectory: input.workingDirectory,
            externalSessionId: input.parentExternalSessionId,
          };
          const root = yield* owner.root(parent);
          const work = workflow.forkSession({
            ...input,
            repoPath,
            workStartGuard: owner.captureGuard(parent),
          });
          return yield* completeStartupSession(
            root.sessionScope.kind === "repository"
              ? policyFor(root.sessionScope).run(parent, "fork session", work)
              : work,
            repoPath,
          );
        }),
      ),
    loadContext: (input: Parameters<typeof runtime.loadContext>[0]) =>
      repositoryPolicy.run(
        input,
        "load session context",
        owner
          .root(input)
          .pipe(Effect.flatMap((root) => runtime.loadContext(withSavedRootScope(input, root)))),
      ),
    loadSessionDiff: (input: Parameters<typeof runtime.loadSessionDiff>[0]) =>
      repositoryPolicy.run(
        input,
        "load session diff",
        owner.root(input).pipe(Effect.andThen(runtime.loadSessionDiff(input))),
      ),
    replyApproval: approvalPolicy.reply,
    replyQuestion: (input: Parameters<typeof runtime.replyQuestion>[0]) =>
      runScopedCommand(input, "reply to question", runtime.replyQuestion),
    allowDeniedAction: (input: Parameters<typeof runtime.allowDeniedAction>[0]) =>
      runScopedCommand(input, "allow denied action", runtime.allowDeniedAction),
    stopSession: (
      input: Parameters<typeof runtime.stopSession>[0],
      options?: { onValidated: (ref: AgentSessionLiveRef) => void },
    ) =>
      owner.supervise(
        Effect.gen(function* () {
          const repoPath = yield* canonicalizeRepoPath(input.repoPath);
          const ref = { ...input, repoPath };
          const root = yield* owner.root(ref);
          owner.cancel(ref);
          cancelModelUpdate(ref);
          options?.onValidated(ref);
          yield* pauseForStop(ref);
          return yield* owner.run(
            { ...ref, sessionScope: root.sessionScope },
            "stop",
            runtime.stopSession(ref).pipe(
              Effect.tap(() => owner.controlAccepted()),
              Effect.andThen(owner.requireStopSettled(ref)),
            ),
          );
        }),
      ),
    stopBackgroundTask: (input: Parameters<typeof runtime.stopBackgroundTask>[0]) =>
      runScopedCommand(input, "stop background task", runtime.stopBackgroundTask),
    releaseSession: (input: Parameters<typeof runtime.releaseSession>[0]) =>
      repositoryPolicy.run(input, "release session", runtime.releaseSession(input)),
    resumeSession: (
      input: AgentSessionResumeIntent & import("@openducktor/core").AgentWorkStartOptions,
    ) =>
      Effect.gen(function* () {
        const repoPath = yield* canonicalizeRepoPath(input.repoPath);
        const ref = { ...input, repoPath };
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
              let systemPrompt = prepared.input.systemPrompt;
              if (continuesTurn) {
                model =
                  (yield* continuationModel(
                    prepared.input,
                    live.type === "live" ? live.session : undefined,
                  )) ?? undefined;
                systemPrompt = (yield* turnPreparation.context(ref)) ?? systemPrompt;
              }
              const runtimeInput = {
                ...prepared.input,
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
                  onWorkIssued: options.onSent,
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
            repoPath,
          ),
          undefined,
          input.workStartGuard?.assertCurrent,
        );
      }),
    prepareUserMessage: (input: AgentSessionSendContent) =>
      Effect.gen(function* () {
        const repoPath = yield* canonicalizeRepoPath(input.repoPath);
        const ref = { ...input, repoPath };
        const policy = policyFor(input.sessionScope);
        return yield* owner.run(
          ref,
          "submission",
          Effect.gen(function* () {
            yield* requireReadySession(ref);
            const prepared = yield* policy.prepareSend(ref);
            const goalCommand = yield* sessionGoalCommandOf(prepared.parts);
            if (goalCommand) yield* goals.requireAllowed(ref, goalCommand);
            return prepared;
          }),
          input.submissionId,
        );
      }),
    sendUserMessage: (input: AgentSessionControlSendInput, options?: SessionLaunchSendOptions) =>
      Effect.gen(function* () {
        const repoPath = yield* canonicalizeRepoPath(input.repoPath);
        const ref = { ...input, repoPath };
        const policy = policyFor(input.sessionScope);
        return yield* owner.run(
          ref,
          "submission",
          Effect.gen(function* () {
            const live = yield* requireReadySession(ref);
            const steering =
              input.delivery === "steer" && live.type === "live" && hasForegroundTurn(live.session);
            if (input.delivery === "steer" && !steering)
              return yield* new HostOperationError({
                operation: "session.steer",
                message:
                  "The running turn ended before steering. Send a new message with current context.",
              });
            const content = yield* policy.prepareSend(ref);
            if (!steering) yield* policy.prepareDelivery(content);
            const goalCommand = yield* sessionGoalCommandOf(content.parts);
            if (goalCommand) return yield* goals.send(content, goalCommand, steering, options);
            const systemPrompt = steering ? undefined : yield* turnPreparation.context(ref);
            const current = yield* checkPending(ref);
            if (steering && (current.type !== "live" || !hasForegroundTurn(current.session)))
              return yield* new HostOperationError({
                operation: "session.steer",
                message:
                  "The running turn ended before steering. Send a new message with current context.",
              });
            const request: AgentSessionControlSendInput = {
              ...content,
              delivery: steering ? ("steer" as const) : ("new_turn" as const),
              systemPrompt: steering ? undefined : (systemPrompt ?? content.systemPrompt),
            };
            if (ref.sessionScope.kind === "workflow" && !steering && current.type === "live") {
              const questionIds = current.session.pendingQuestions
                .filter((question) => question.blocking === false)
                .map((question) => question.requestId);
              if (questionIds.length > 0) request.resolvedQuestionRequestIds = questionIds;
            }
            const accepted = yield* deliverWithOwner(
              owner,
              ref,
              (guard) => runtime.sendUserMessage(request, guard),
              options?.onSent,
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
    updateSessionModel: (input: Parameters<typeof runtime.updateSessionModel>[0]) =>
      Effect.gen(function* () {
        const repoPath = yield* canonicalizeRepoPath(input.repoPath);
        const ref = { ...input, repoPath };
        const policy = policyFor(input.sessionScope);
        return yield* owner.run(
          ref,
          "model",
          Effect.gen(function* () {
            yield* readAvailableSession(ref);
            yield* waitUntilReady(ref);
            yield* policy.run(
              ref,
              "model",
              Effect.gen(function* () {
                yield* checkPending(ref);
                const prepared = yield* policy.prepareModelUpdate(ref);
                if (input.model)
                  yield* turnPreparation.model(
                    ref,
                    {
                      ...input.model,
                      profileId: input.model.profileId ?? prepared.previousModel?.profileId,
                      runtimeKind: input.runtimeKind,
                    },
                    prepared.previousModel
                      ? { ...prepared.previousModel, runtimeKind: input.runtimeKind }
                      : null,
                  );
                yield* updateModel(prepared);
              }),
            );
          }),
          undefined,
          input.workStartGuard?.assertCurrent,
        );
      }),
  };
};
