import type { AgentSessionLiveEnvelope, AgentSessionLiveRef } from "@openducktor/contracts";
import { Effect } from "effect";
import type { AgentMessageDeliveryService } from "./agent-message-delivery-service";
import type { AgentSessionLiveControlPort } from "./agent-session-live-state-service";

/**
 * The live sessions of the runner, with the message queues of the server in each snapshot. The
 * server builds its message queues after this port, so it reads them at each call. A queue that
 * the server recovered at startup waits for its session to reattach. The server queues carry no
 * live sequence of the runner, so clients order them by their revision.
 */
export const withServerMessageQueues = (
  live: AgentSessionLiveControlPort,
  messageQueues: () => Pick<AgentMessageDeliveryService, "listQueues" | "observeAttached">,
  listRuns?: import("../subagents/subagent-coordinator").SubagentCoordinator["listRuns"],
): AgentSessionLiveControlPort => {
  const observeAttached = (ref: AgentSessionLiveRef) =>
    Effect.sync(() => messageQueues().observeAttached(ref));
  return {
    ...live,
    attach: (input) =>
      live.attach(input).pipe(
        Effect.map((snapshot) => ({
          ...snapshot,
          messageQueues: messageQueues().listQueues(snapshot),
          ...(listRuns && { subagentRuns: listRuns(snapshot) }),
        })),
      ),
    // Only a completed reattach or continuation attaches a recovered queue. A snapshot can list a
    // session whose controls the runtime has not installed yet.
    resumeSession: (input) =>
      live.resumeSession(input).pipe(Effect.tap(() => observeAttached(input))),
    continueInterruptedTurn: (input) =>
      live.continueInterruptedTurn(input).pipe(Effect.tap(() => observeAttached(input))),
  };
};

/** A turn that ends without completion pauses the queue of its session. */
const pausesQueue = (envelope: AgentSessionLiveEnvelope) =>
  envelope.type === "transcript_event" &&
  envelope.event.type === "session_turn_finished" &&
  envelope.event.turnOutcome !== "completed";

/** Gives the live changes of the runner to the message queues of the server. */
export type LiveChangeQueueFeed = {
  /**
   * Publishes one live change, and gives it to the message queues after its publication. A turn
   * that ends without completion pauses its queue before the clients see the failure: the queues
   * read it with the earlier changes that they did not read, before its publication.
   */
  publish<E>(
    envelope: AgentSessionLiveEnvelope,
    publish: Effect.Effect<void, E>,
  ): Effect.Effect<void, E>;
  /** Starts a batch of live changes. The queues read the changes of a batch at its end. */
  openBatch(): void;
  /** Ends the batch. The queues read the changes that they did not read, in their order. */
  closeBatch(): Effect.Effect<void>;
};

/**
 * Gives the live changes of the runner to the message queues of the server, one batch at a time.
 * A batch holds the changes of one adapter batch of the runner. The queues read a pause before a
 * release of the same batch, so a queued message does not start to send when the turn that it
 * waits for was interrupted. A change outside a batch is a batch of one change. Run the calls one
 * at a time, in the order of the host events.
 */
export const createLiveChangeQueueFeed = (
  messageQueues: Pick<AgentMessageDeliveryService, "observeChanges">,
): LiveChangeQueueFeed => {
  // The server end of the runner link does not tell this feed when the link closes. A batch that
  // a closed link did not end stays open, and the queues then read later changes only at the next
  // batch end. Now the link closes only with the host. A reconnect must end this batch.
  let batchOpen = false;
  // The published changes of the open batch that the queues did not read yet.
  const unread: AgentSessionLiveEnvelope[] = [];
  const readUnread = Effect.suspend(() =>
    unread.length === 0 ? Effect.void : messageQueues.observeChanges(unread.splice(0)),
  );
  return {
    publish: (envelope, publish) =>
      Effect.suspend(() => {
        if (!pausesQueue(envelope))
          return publish.pipe(
            Effect.andThen(
              Effect.suspend(() => {
                unread.push(envelope);
                return batchOpen ? Effect.void : readUnread;
              }),
            ),
          );
        const changes = [...unread.splice(0), envelope];
        return messageQueues.observeChanges(changes).pipe(Effect.andThen(publish));
      }),
    openBatch: () => {
      batchOpen = true;
    },
    closeBatch: () =>
      Effect.suspend(() => {
        batchOpen = false;
        return readUnread;
      }),
  };
};
