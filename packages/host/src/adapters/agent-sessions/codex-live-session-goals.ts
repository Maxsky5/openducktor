import type { AgentSessionLiveRef } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError, HostOperationErrorAggregate } from "../../effect/host-errors";
import type { AgentSessionRuntimeAdapterPort } from "../../ports/agent-session-live-adapter-port";
import { messageAcceptedFailure } from "../../ports/agent-session-send-error";
import { stopCodexSession } from "../codex/codex-session-stop";
import type { CodexSessionTarget } from "../codex/codex-thread-lookup";
import type { CodexSessionController } from "./codex-live-session-adapter-contract";

/** The goal controls of the Codex live-session adapter. Codex reports each goal change live. */
export const createCodexGoalControls = ({
  controller,
  refreshProjection,
  sessionError,
  messageError,
  stopTarget,
}: {
  readonly controller: Pick<CodexSessionController, "controlGoal" | "pauseGoalForStop">;
  readonly stopTarget: Pick<
    CodexSessionTarget,
    "codexAppServer" | "directoriesMatch" | "runtimeId"
  >;
  readonly refreshProjection: () => Effect.Effect<void, HostError>;
  readonly sessionError: (
    operation: string,
    externalSessionId: string,
  ) => (cause: unknown) => HostOperationErrorAggregate;
  /** Keeps a refusal or an acceptance that the runtime reported, as for a message. */
  readonly messageError: (
    operation: string,
    input: AgentSessionLiveRef,
  ) => (cause: unknown) => HostError;
}) => ({
  controlGoal: ((input, options) =>
    Effect.tryPromise({
      try: () => controller.controlGoal(input, options),
      catch: messageError("codex-live-session.control-goal", input),
    }).pipe(
      // A failed publication keeps the action accepted, so the user does not repeat it.
      Effect.tap((accepted) =>
        refreshProjection().pipe(
          Effect.mapError(messageAcceptedFailure(input, accepted, "live_update")),
        ),
      ),
    )) satisfies AgentSessionRuntimeAdapterPort["controlGoal"],
  /**
   * Interrupts the running turn of a session. An interrupt does not pause a Codex goal, so Stop
   * pauses an active goal first. A failed pause fails Stop. Returns the ID of the interrupted turn.
   */
  stopTurn: (input: AgentSessionLiveRef) =>
    Effect.tryPromise({
      try: () => controller.pauseGoalForStop(input),
      catch: sessionError("codex-live-session.pause-goal-for-stop", input.externalSessionId),
    }).pipe(
      Effect.andThen(
        stopCodexSession({
          ...stopTarget,
          externalSessionId: input.externalSessionId,
          workingDirectory: input.workingDirectory,
        }),
      ),
    ),
});
