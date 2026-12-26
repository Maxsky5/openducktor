import {
  type AgentSessionAuthorizedRoot,
  type AgentSessionGoalControlInput,
  type AgentSessionLiveRef,
  type AgentSessionScope,
  GOAL_SLASH_COMMAND,
} from "@openducktor/contracts";
import { type AgentSessionGoalCommand, goalCommandStartsWork } from "@openducktor/core";
import {
  AgentSessionBusyError,
  messageAcceptedFailure,
} from "../../ports/agent-session-send-error";
import type { createSessionCommandReadiness } from "./session-command-readiness";
import { hasForegroundTurn, isGoalDrivingWork } from "./session-foreground-readiness";
import { Clock, Effect } from "effect";
import { HostValidationError, toHostOperationError } from "../../effect/host-errors";
import type { SessionLaunchSendOptions } from "../../ports/session-launch-runtime-port";
import type { AgentSessionLiveStateService } from "./agent-session-live-state-service";
import type {
  AgentSessionOperationPolicy,
  AgentSessionSendContent,
} from "./agent-session-operation-policy";
import type { SessionGoalRules } from "./session-goal-rules";
import type { createSessionOperationOwner } from "./session-operation-owner";
import { deliverWithOwner } from "./session-owner-delivery";
import { savedRootScope } from "./session-saved-scope";
import type { createSessionTurnPreparation } from "./session-turn-preparation";

/** The `/goal` messages and the goal row actions of the session command service. */
export const createSessionGoalCommands = ({
  goalRules,
  sideChats,
  owner,
  runtime,
  turnPreparation,
  checkPending,
  policyFor,
}: {
  goalRules: SessionGoalRules;
  sideChats: Pick<import("./side-chat-commands").SideChatCommands, "send"> | undefined;
  owner: ReturnType<typeof createSessionOperationOwner>;
  runtime: Pick<AgentSessionLiveStateService, "controlGoal" | "sendUserMessage">;
  turnPreparation: Pick<ReturnType<typeof createSessionTurnPreparation>, "context">;
  checkPending: ReturnType<typeof createSessionCommandReadiness>["checkPending"];
  policyFor: (scope: AgentSessionScope) => AgentSessionOperationPolicy;
}) => {
  /** Checks the command against the runtime profile of the saved root of the session. */
  const requireAllowed = (
    ref: AgentSessionLiveRef,
    command: AgentSessionGoalCommand,
    root: Pick<AgentSessionAuthorizedRoot, "runtimeProfileId">,
  ) =>
    goalRules
      .blockedReason(ref.runtimeKind, command, root.runtimeProfileId)
      .pipe(
        Effect.flatMap((reason) =>
          reason === null
            ? Effect.void
            : Effect.fail(new HostValidationError({ field: "parts", message: reason })),
        ),
      );

  /** Runs a `/goal` message as a native goal action inside its submission. */
  const send = (
    content: AgentSessionSendContent,
    command: AgentSessionGoalCommand,
    steering: boolean,
    options?: Pick<SessionLaunchSendOptions, "onSent" | "launchHold">,
  ) =>
    Effect.gen(function* () {
      if (steering)
        return yield* new HostValidationError({
          field: "delivery",
          message: "A slash command cannot join running work.",
        });
      yield* requireAllowed(content, command, yield* owner.root(content));
      const current = yield* checkPending(content);
      // A runtime can set a goal inside a running turn, so the queue keeps the message until the
      // turn ends. While the goal itself drives the work, a turn always runs, so the command applies
      // at once, like the goal row actions. A launch holds its idle new session as running, so the
      // first `/goal` of the launch skips this check.
      if (
        !options?.launchHold &&
        current.type === "live" &&
        hasForegroundTurn(current.session) &&
        !isGoalDrivingWork(current.session)
      )
        return yield* new AgentSessionBusyError({
          message: `/${GOAL_SLASH_COMMAND.trigger} waits until the running turn ends.`,
          cause: null,
        });
      const systemPrompt =
        command.kind === "set"
          ? ((yield* turnPreparation.context(content)) ?? content.systemPrompt)
          : undefined;
      const input = {
        runnerId: content.runnerId,
        workspaceId: content.workspaceId,
        runtimeKind: content.runtimeKind,
        workingDirectory: content.workingDirectory,
        externalSessionId: content.externalSessionId,
        sessionScope: content.sessionScope,
        command,
        systemPrompt,
        submissionId: content.submissionId,
      };
      const accepted = yield* deliverWithOwner(
        owner,
        content,
        (guard) => {
          if (!sideChats || command.kind !== "set") return runtime.controlGoal(input, guard);
          return sideChats.send(
            {
              ...content,
              systemPrompt,
              delivery: "new_turn",
              parts: [
                { kind: "slash_command", command: GOAL_SLASH_COMMAND },
                { kind: "text", text: command.objective },
              ],
            },
            (prepared, firstSideChatMessage) => {
              if (!firstSideChatMessage) return runtime.controlGoal(input, guard);
              // Only Antigravity can deliver the goal with the first message and its context.
              if (prepared.runtimeKind === "antigravity")
                return runtime.sendUserMessage(prepared, guard);
              return Effect.fail(
                new HostValidationError({
                  field: "parts",
                  message: "Send a message before setting a goal in this side chat.",
                }),
              );
            },
          );
        },
        options?.onSent,
      );
      if (accepted.type === "user_message")
        yield* policyFor(content.sessionScope)
          .recordAcceptedMessage(content, accepted)
          .pipe(Effect.mapError(messageAcceptedFailure(content, accepted, "record_message")));
      else if (command.kind === "set")
        yield* policyFor(content.sessionScope)
          .recordAcceptedGoal(content, {
            text: command.objective,
            occurredAt: yield* Clock.currentTimeMillis,
          })
          .pipe(Effect.mapError(messageAcceptedFailure(content, accepted, "record_message")));
      return accepted;
    });

  /**
   * A goal row action. It neither holds the submission nor changes the message queue. A Stop
   * after the action starts cancels an action that starts work, so Resume cannot outlive Stop.
   */
  const applyAction = (input: AgentSessionGoalControlInput) =>
    owner.supervise(
      Effect.gen(function* () {
        const { action, ...ref } = input;
        const command: AgentSessionGoalCommand = { kind: action };
        const guard = goalCommandStartsWork(command) ? owner.captureGuard(ref) : undefined;
        const root = yield* owner.root(ref);
        yield* requireAllowed(ref, command, root);
        const policy = policyFor(root.sessionScope);
        return yield* policy.run(
          ref,
          `${action} goal`,
          Effect.gen(function* () {
            // The policy refuses a chat that the user archived.
            yield* policy.validateRef(ref);
            if (guard)
              yield* Effect.try({
                try: guard.assertCurrent,
                catch: (cause) => toHostOperationError(cause, "session.goal"),
              });
            const sessionScope = savedRootScope(ref.sessionScope, root);
            return yield* runtime
              .controlGoal(
                { ...ref, sessionScope, command },
                { assertCurrent: guard?.assertCurrent },
              )
              .pipe(Effect.asVoid);
          }),
        );
      }),
    );

  return { requireAllowed, send, applyAction };
};
