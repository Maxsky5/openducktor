import type {
  AgentMessageTarget,
  AgentSessionHistoryMessage,
  AgentSessionScope,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { OutageRecovery } from "../runners/outage-recovery";
import {
  type SessionNotificationOccurrence,
  toNotificationStatus,
} from "./session-notification-builder";

/** Reads one message of a session from its runtime history. */
export type ReadReply = (
  target: AgentMessageTarget,
  messageId: string,
) => Effect.Effect<AgentSessionHistoryMessage | null, HostError>;

/**
 * Shows the reply of a turn that ended in an outage, as the alert of a live turn does. The alert
 * keeps its general text when the reply is not readable. The session shows the cause.
 */
export const withMissedReply = (
  occurrence: SessionNotificationOccurrence,
  { snapshot, replyIds }: Pick<OutageRecovery, "snapshot" | "replyIds">,
  deps: { readReply: ReadReply; associationOf: (key: string) => AgentSessionScope | null },
): Effect.Effect<SessionNotificationOccurrence> =>
  Effect.gen(function* () {
    const { navigationTarget: target, workspaceId } = occurrence;
    if (target.type !== "agent_session") return occurrence;
    const key = agentSessionRefKey({ workspaceId, ...target.session });
    const session = snapshot.sessions.find(({ ref }) => agentSessionRefKey(ref) === key);
    const replyId = replyIds.get(key);
    const sessionScope = deps.associationOf(key);
    if (!session || !replyId || !sessionScope) return occurrence;
    const { ref, runtimeProfileId } = session;
    const reply = yield* Effect.result(
      deps.readReply({ ...ref, runtimeProfileId, sessionScope }, replyId),
    );
    const status =
      reply._tag === "Success" && reply.success && toNotificationStatus(reply.success.text);
    return status ? { ...occurrence, status } : occurrence;
  });
