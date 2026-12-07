import {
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
import {
  type HostError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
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
  owner,
  runtime,
  turnPreparation,
  checkPending,
  canonicalizeRepoPath,
  policyFor,
}: {
  goalRules: SessionGoalRules;
  owner: ReturnType<typeof createSessionOperationOwner>;
  runtime: Pick<AgentSessionLiveStateService, "controlGoal">;
  turnPreparation: Pick<ReturnType<typeof createSessionTurnPreparation>, "context">;
  checkPending: ReturnType<typeof createSessionCommandReadiness>["checkPending"];
  canonicalizeRepoPath: (repoPath: string) => Effect.Effect<string, HostError>;
  policyFor: (scope: AgentSessionScope) => AgentSessionOperationPolicy;
}) => {
  const requireAllowed = (
    ref: AgentSessionLiveRef,
    command: AgentSessionGoalCommand,
    runtimeProfileId?: import("@openducktor/contracts").RuntimeProfileId,
  ) =>
    goalRules
      .blockedReason(ref.runtimeKind, command, runtimeProfileId)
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
      yield* requireAllowed(content, command);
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
        repoPath: content.repoPath,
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
        (guard) => runtime.controlGoal(input, guard),
        options?.onSent,
      );
      // A goal brings no user message, so its objective names the chat and marks its activity.
      if (command.kind === "set")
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
        const repoPath = yield* canonicalizeRepoPath(input.repoPath);
        const { action, ...target } = input;
        const ref = { ...target, repoPath };
        const command: AgentSessionGoalCommand = { kind: action };
        const guard = goalCommandStartsWork(command) ? owner.captureGuard(ref) : undefined;
        const root = yield* owner.root(ref);
        yield* requireAllowed(ref, command, root.runtimeProfileId);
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
