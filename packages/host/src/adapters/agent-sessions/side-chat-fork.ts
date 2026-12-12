import type { AgentSessionHistoryMessage } from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostError, toHostOperationError } from "../../effect/host-errors";
import type {
  SideChatForkSource,
  SideChatNativeFork,
} from "../../ports/agent-session-live-adapter-port";
import type { RuntimeQueryError } from "../../ports/runtime-query-error";

/** For a fork at the current point, Codex and OpenCode need the accepted prompt in native history. */
export function sideChatForkFromHistory(
  source: SideChatForkSource,
  readHistory: () => Effect.Effect<AgentSessionHistoryMessage[], RuntimeQueryError | HostError>,
): Effect.Effect<SideChatNativeFork | null, HostError> {
  if (source.lastCompleted) return Effect.succeed({ forkPoint: source.lastCompleted });
  if (!source.active) return Effect.succeed({});
  return readHistory().pipe(
    Effect.catchTag("RuntimeQueryError", (cause) =>
      Effect.fail(toHostOperationError(cause, `${source.runtimeKind}.sideChatFork`)),
    ),
    Effect.map((history) =>
      history.some((item) => item.role === "user" && item.messageId === source.acceptedMessageId)
        ? { activeForkMessageId: source.acceptedMessageId }
        : null,
    ),
  );
}
