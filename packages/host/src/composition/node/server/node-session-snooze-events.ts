import type { AgentSessionLiveEnvelope } from "@openducktor/contracts";
import { Effect } from "effect";
import type { SessionSnoozeService } from "../../../application/agent-sessions/session-snooze-service";
import type { HostEventBusPort } from "../../../events/host-event-bus";

/**
 * The live changes that the server publishes itself: the saved records of a task and the side
 * chats and delegated sessions. The runner changes reach the snoozes through the runner link.
 */
export const isServerRecordChange = (envelope: AgentSessionLiveEnvelope) =>
  envelope.type === "task_session_records_updated" ||
  envelope.type === "side_chat_record_changed" ||
  envelope.type === "subagent_link_changed";

/** Starts the snoozes after the runner, and gives them the saved chat and record changes. */
export const createNodeSessionSnoozeEvents = (
  snoozes: SessionSnoozeService,
  eventBus: HostEventBusPort | undefined,
) => {
  const unsubscribes: Array<() => void> = [];
  return {
    initialize: () =>
      snoozes.initialize().pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (!eventBus) return;
            unsubscribes.push(
              eventBus.subscribe("openducktor://workspace-session-updated", (event) => {
                if (event.channel === "openducktor://workspace-session-updated")
                  snoozes.acceptWorkspaceSession(event.payload.workspaceId, event.payload.session);
              }),
              eventBus.subscribe("openducktor://agent-session-live-event", (event) => {
                if (
                  event.channel === "openducktor://agent-session-live-event" &&
                  isServerRecordChange(event.payload)
                )
                  snoozes.acceptLive(event.payload);
              }),
            );
          }),
        ),
      ),
    dispose: () =>
      Effect.suspend(() => {
        for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
        return snoozes.dispose();
      }),
  };
};
