import type { AgentSessionLiveRef, AgentSessionControlSendInput } from "@openducktor/contracts";
import { BLOCKED_ON_INPUT_REASON } from "@openducktor/core";
import { Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { AgentSessionLiveStateService } from "./agent-session-live-state-service";
import { AgentSessionBusyError } from "../../ports/agent-session-send-error";
import {
  hasBlockingInput,
  hasForegroundTurn,
  isReadyForTurn,
} from "./session-foreground-readiness";

/** The live session checks that each session command runs before it calls the runtime. */
export const createSessionCommandReadiness = (
  runtime: Pick<AgentSessionLiveStateService, "read">,
) => {
  const readAvailableSession = (ref: AgentSessionLiveRef) =>
    Effect.gen(function* () {
      const { runnerId, workspaceId, runtimeKind, workingDirectory, externalSessionId } = ref;
      const live = yield* runtime.read({
        runnerId,
        workspaceId,
        runtimeKind,
        workingDirectory,
        externalSessionId,
      });
      if (live.type === "live" && live.session.statusUnavailableReason)
        return yield* new HostOperationError({
          operation: "session.prepare",
          message: live.session.statusUnavailableReason,
        });
      return live;
    });
  type NoticeDelivery = AgentSessionControlSendInput["delivery"];
  const checkPending = (ref: AgentSessionLiveRef, notice?: NoticeDelivery) =>
    readAvailableSession(ref).pipe(
      Effect.flatMap((live) => {
        if (notice && live.type === "live") {
          const ready =
            notice === "steer"
              ? hasForegroundTurn(live.session) && !hasBlockingInput(live.session)
              : isReadyForTurn(live.session);
          if (!ready)
            return new AgentSessionBusyError({
              message:
                "The session changed before notice delivery. Wait for the next eligible turn.",
              cause: null,
            });
        }
        if (live.type === "live" && hasBlockingInput(live.session))
          return new HostOperationError({
            operation: "session.prepare",
            message: BLOCKED_ON_INPUT_REASON,
          });
        return Effect.succeed(live);
      }),
    );
  const requireReadySession = (ref: AgentSessionLiveRef, notice?: NoticeDelivery) =>
    Effect.gen(function* () {
      const live = yield* checkPending(ref, notice);
      if (live.type !== "live")
        return yield* new HostValidationError({
          field: "externalSessionId",
          message: "The session is not attached to its runtime. Reopen the session before sending.",
        });
      return live;
    });
  return { readAvailableSession, checkPending, requireReadySession };
};
