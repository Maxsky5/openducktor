import {
  type AcceptedAgentInput,
  type AcceptedAgentUserMessage,
  type AgentSessionControlSendInput,
  type AgentSessionLiveAllowDeniedActionInput,
  type RunnerWorkspaceRef,
  acceptedAgentUserMessageSchema,
  goalCommandParts,
} from "@openducktor/contracts";
import { GOAL_COMMAND_ACCEPTED } from "@openducktor/core";
import { Effect, Exit } from "effect";
import {
  causeMessage,
  type HostError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import { parseAdapterOutput as parseClaudeLiveSessionOutput } from "../../effect/zod-output";
import type {
  AgentSessionControlAdapterPort,
  AgentSessionControlGoalInput,
  AgentSessionLiveAdapterMutation,
  AgentSessionSendOptions,
} from "../../ports/agent-session-live-adapter-port";
import {
  messageAcceptedFailure,
  toAgentSessionSendError,
} from "../../ports/agent-session-send-error";
import {
  beginClaudeGoalCommand,
  type ClaudeGoalCommand,
  currentClaudeGoalEvent,
  forgetEndedClaudeGoal,
  restoreClaudeSessionGoal,
} from "../claude/claude-agent-sdk-goals";
import { canStartUserTurn } from "../claude/claude-agent-sdk-turn-policy";
import type { ClaudeLiveEvent, ClaudeSessionContext } from "../claude/claude-agent-sdk-types";
import { toClaudeRuntimeUserMessageEvent } from "./claude-live-session-service-inputs";
import type { createClaudeLiveSessionEventCoordinator } from "./claude-live-session-event-coordinator";
import type { createClaudeLiveSessionState } from "./claude-live-session-state";

type SendControls = Pick<AgentSessionSendOptions, "assertCurrent" | "onSent"> & {
  /** The user did not write the message, so no reader shows it. */
  readonly hidden?: true;
};
type GoalTarget = Omit<AgentSessionControlGoalInput, "command">;

/** The message and goal controls of the Claude live-session adapter. */
export const createClaudeMessageControls = ({
  commit,
  runSessionControl,
  requireSessionContext,
  send,
  state,
}: {
  commit: <Value>(
    operation: string,
    mutation: () => AgentSessionLiveAdapterMutation<Value>,
  ) => Effect.Effect<Value, HostError>;
  runSessionControl: ReturnType<
    typeof createClaudeLiveSessionEventCoordinator
  >["runSessionControl"];
  requireSessionContext: (
    externalSessionId: string,
  ) => Effect.Effect<ClaudeSessionContext, HostError>;
  /** Sends one message through the Claude service. */
  send: (
    input: AgentSessionControlSendInput,
    options?: SendControls,
  ) => Effect.Effect<AcceptedAgentUserMessage, HostError>;
  state: ReturnType<typeof createClaudeLiveSessionState>;
}) => {
  /** Sends one message and publishes its accepted user message. */
  const sendAndPublish = (
    input: AgentSessionControlSendInput,
    options?: SendControls,
  ): Effect.Effect<AcceptedAgentUserMessage, HostError> =>
    Effect.suspend(() => {
      let acceptedMessage: AcceptedAgentUserMessage | null = null;
      return runSessionControl(
        input.externalSessionId,
        Effect.suspend(() => send(input, options)).pipe(
          Effect.flatMap((output) =>
            parseClaudeLiveSessionOutput(
              acceptedAgentUserMessageSchema,
              output,
              "claude-live-session.normalize-user-message",
            ),
          ),
          Effect.tap((accepted) =>
            Effect.sync(() => {
              acceptedMessage = accepted;
            }),
          ),
        ),
        (accepted) =>
          requireSessionContext(input.externalSessionId).pipe(
            Effect.flatMap((session) =>
              commit("claude-live-session.publish-user-message", () => {
                state.reactivateSession(input);
                return {
                  value: accepted,
                  changes: state.applyEvent(session, toClaudeRuntimeUserMessageEvent(accepted)),
                };
              }),
            ),
          ),
      ).pipe(
        Effect.mapError((cause) =>
          acceptedMessage
            ? messageAcceptedFailure(input, acceptedMessage, "live_update")(cause)
            : cause,
        ),
      );
    });

  const publishGoal = (session: ClaudeSessionContext, event: ClaudeLiveEvent) =>
    commit("claude-live-session.publish-goal", () => ({
      value: undefined,
      changes: state.applyEvent(session, event),
    }));

  /**
   * Sends a Claude `/goal` command and waits until Claude reports its outcome. Claude never runs
   * a slash command inside a running turn, so a command during a goal turn uses priority `now`,
   * which stops the turn and then sets or clears the goal. The goal shows as clearing until the clear ends, so
   * the command turn of the clear does not show it as active.
   */
  const runGoalCommand = (
    input: GoalTarget,
    command: ClaudeGoalCommand,
    options?: SendControls,
  ): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      const session = yield* requireSessionContext(input.externalSessionId);
      const wait = yield* Effect.try({
        try: () => beginClaudeGoalCommand(session, command),
        catch: (cause) => toHostOperationError(cause, "claude-live-session.goal"),
      });
      const sendInput: AgentSessionControlSendInput = {
        runnerId: input.runnerId,
        workspaceId: input.workspaceId,
        runtimeKind: input.runtimeKind,
        workingDirectory: input.workingDirectory,
        externalSessionId: input.externalSessionId,
        sessionScope: input.sessionScope,
        parts: goalCommandParts(command.kind === "set" ? command.objective : "clear"),
        delivery: canStartUserTurn(session) ? "new_turn" : "steer",
      };
      if (input.systemPrompt !== undefined) sendInput.systemPrompt = input.systemPrompt;
      if (input.submissionId !== undefined) sendInput.submissionId = input.submissionId;
      // Observe the outcome now: a failed send cancels the wait, and the send error then reports it.
      const outcome = wait.outcome.then(
        () => null,
        (cause: unknown) => cause,
      );
      const publishCurrentGoal = () =>
        publishGoal(session, currentClaudeGoalEvent(session, new Date().toISOString()));
      const result = yield* Effect.gen(function* () {
        if (command.kind === "clear") yield* publishCurrentGoal();
        yield* sendAndPublish(sendInput, options);
        const failure = yield* Effect.promise(() => outcome);
        if (failure === null) return;
        return yield* Effect.fail(
          toAgentSessionSendError(failure) ??
            toHostOperationError(failure, "claude-live-session.goal", {
              externalSessionId: input.externalSessionId,
            }),
        );
      }).pipe(
        // A failed or interrupted send ends the wait. After an outcome, cancel does nothing.
        Effect.ensuring(Effect.sync(wait.cancel)),
        Effect.exit,
      );
      // A failed clear keeps the goal, which is no longer clearing.
      if (command.kind === "clear") yield* publishCurrentGoal();
      return yield* result;
    });

  /**
   * Allows one call that the auto mode classifier denied. Like Claude Code, it sends a hidden
   * consent that names the exact call: it steers a running turn or starts a turn. Claude checks
   * the retry again. The snapshot shows the Allow state on every client.
   */
  const allowDeniedAction = (
    input: AgentSessionLiveAllowDeniedActionInput,
  ): Effect.Effect<void, HostError> =>
    runSessionControl(
      input.externalSessionId,
      Effect.gen(function* () {
        const session = yield* requireSessionContext(input.externalSessionId);
        const allow = session.toolDenialsByCallId.get(input.callId)?.allow;
        const begun = allow
          ? yield* commit("claude-live-session.begin-allow", () =>
              state.beginDeniedActionAllow(input, input.callId),
            )
          : "missing";
        if (begun !== "accepted" || !allow)
          return yield* new HostValidationError({
            field: "callId",
            message:
              begun === "missing"
                ? `Call '${input.callId}' has no Allow action. Only an auto mode denial of a running main Claude session can be allowed.`
                : `Call '${input.callId}' is already ${begun}. Wait for the agent to retry it.`,
            details: { externalSessionId: input.externalSessionId, callId: input.callId },
          });
        return yield* Effect.exit(
          send(
            {
              runnerId: input.runnerId,
              workspaceId: input.workspaceId,
              runtimeKind: input.runtimeKind,
              workingDirectory: input.workingDirectory,
              externalSessionId: input.externalSessionId,
              sessionScope: session.input.sessionScope,
              parts: [{ kind: "text", text: allow.consent }],
              delivery: canStartUserTurn(session) ? "new_turn" : "steer",
            },
            { hidden: true },
          ),
        );
      }),
      (sent) =>
        commit("claude-live-session.settle-allow", () => ({
          value: undefined,
          changes: state.settleDeniedActionAllow(
            input,
            input.callId,
            Exit.isFailure(sent) ? causeMessage(sent.cause) : undefined,
          ),
        })).pipe(Effect.andThen(sent), Effect.asVoid),
    );

  return {
    allowDeniedAction,
    sendUserMessage: sendAndPublish,
    controlGoal: (
      input: Parameters<AgentSessionControlAdapterPort["controlGoal"]>[0],
      options?: SendControls,
    ): Effect.Effect<AcceptedAgentInput, HostError> =>
      requireSessionContext(input.externalSessionId).pipe(
        Effect.flatMap((session) => {
          const { command } = input;
          if (command.kind === "pause" || command.kind === "resume")
            return Effect.fail(
              new HostValidationError({
                field: "command",
                message: `Claude cannot ${command.kind} a goal.`,
              }),
            );
          if (command.kind === "clear") {
            const forgotten = forgetEndedClaudeGoal(session, new Date().toISOString());
            if (forgotten) return publishGoal(session, forgotten);
          }
          return runGoalCommand(input, command, options);
        }),
        Effect.as(GOAL_COMMAND_ACCEPTED),
      ),
    /**
     * Publishes the goal that Claude restores for a resumed, continued, or forked session. A
     * failed read keeps the session and reports the failure on it.
     */
    restoreGoal: ({ runnerId, workspaceId }: RunnerWorkspaceRef, externalSessionId: string) =>
      requireSessionContext(externalSessionId).pipe(
        Effect.flatMap((session) =>
          Effect.tryPromise({
            try: () => restoreClaudeSessionGoal(session, new Date().toISOString()),
            catch: (cause) =>
              toHostOperationError(cause, "claude-live-session.restore-goal", {
                externalSessionId,
              }),
          }).pipe(
            Effect.flatMap((event) => publishGoal(session, event)),
            Effect.catch((failure) =>
              commit("claude-live-session.report-goal-failure", () => ({
                value: undefined,
                changes: [
                  {
                    type: "fault",
                    runnerId,
                    workspaceId,
                    operation: "claude-live-session.restore-goal",
                    message: failure.message,
                    ref: {
                      runnerId,
                      workspaceId,
                      runtimeKind: "claude",
                      workingDirectory: session.input.workingDirectory,
                      externalSessionId,
                    },
                  },
                ],
              })),
            ),
          ),
        ),
      ),
  };
};
