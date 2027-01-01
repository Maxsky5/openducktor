import type { AgentSessionLiveEnvelope, HostEventEnvelope } from "@openducktor/contracts";
import { type Cause, Effect, Queue, Deferred } from "effect";
import type { AgentMessageDeliveryService } from "../../../application/agent-sessions/agent-message-delivery-service";
import { createLiveChangeQueueFeed } from "../../../application/agent-sessions/server-message-queue-live";
import {
  type ReadDisabledModels,
  withServerCatalogChoices,
} from "../../../application/runtimes/runtime-model-selection";
import { runnerFailure } from "../../../application/runners/runner-failure";
import { qualifyUsageProgress } from "../../../domain/usage/aggregate-usage";
import {
  causeMessage,
  HostOperationError,
  HostValidationError,
  type HostError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import type { RunnerLinkServerSide } from "../../../ports/runner-link-channel-port";
import { withRunner } from "../../../ports/runner-registry-port";
import { referencesOtherRunner, resourceScope } from "./resource-scope";
import type { RunnerInputScope } from "./runner-input-scope";

/** The forwarder of the host events of a runner. */
type RunnerHostEventForwarder = Pick<RunnerLinkServerSide, "onHostEvent" | "onHostEventBatch"> & {
  /** Wait until the forwarder has handled all events received so far. */
  flush(): Effect.Effect<void>;
  /** Finish the pending events and refuse new events. */
  close(): void;
};

/**
 * Republishes the host events of a runner for the clients of the server, one at a time in their
 * order. The message queues belong to the server, so it fills them in each live snapshot, and the
 * queues read each live change. A batch of the runner holds the live changes of one adapter batch,
 * and the queues read them as one batch. Then `observeLive` reads the published live change.
 */
export const createRunnerHostEventForwarder = ({
  scope,
  publish,
  messageQueues,
  confirmQueued,
  readDisabledModels,
  observeLive,
  reportFailure,
}: {
  scope: RunnerInputScope;
  publish: (envelope: HostEventEnvelope) => void;
  messageQueues: Pick<AgentMessageDeliveryService, "listQueues" | "observeChanges"> & {
    listRuns?: import("../../../application/subagents/subagent-coordinator").SubagentCoordinator["listRuns"];
  };
  confirmQueued?:
    | ((envelope: AgentSessionLiveEnvelope) => Effect.Effect<AgentSessionLiveEnvelope, HostError>)
    | undefined;
  /** The models that are off on the runner, for a runner that cannot read them itself. */
  readDisabledModels: ReadDisabledModels;
  observeLive: (envelope: AgentSessionLiveEnvelope) => void;
  reportFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void>;
}): RunnerHostEventForwarder => {
  const { connection, authorizeEvent, isCurrent, journaled } = scope;
  const { runnerId, kind } = connection.authority;
  const queueFeed = createLiveChangeQueueFeed({
    observeChanges: (items) =>
      isCurrent() ? messageQueues.observeChanges(items, journaled) : Effect.void,
  });

  const forwardLive = (source: AgentSessionLiveEnvelope) =>
    Effect.gen(function* () {
      if (
        source.type === "message_queue_updated" ||
        source.type === "side_chat_record_changed" ||
        source.type === "subagent_link_changed" ||
        source.type === "session_snooze_changed" ||
        source.type === "subagent_run_changed"
      )
        return yield* new HostValidationError({
          field: "event",
          message: "Only the server can publish queue, snooze or child session records.",
        });
      yield* authorizeEvent(source);
      let payload: AgentSessionLiveEnvelope = source;
      if (payload.type === "snapshot") {
        payload = {
          ...payload,
          messageQueues: messageQueues.listQueues(payload),
          ...(messageQueues.listRuns && { subagentRuns: messageQueues.listRuns(payload) }),
        };
      } else if (
        confirmQueued &&
        payload.type === "transcript_event" &&
        payload.event.type === "user_message"
      ) {
        // Match a late receipt before the queue removes the submission.
        payload = yield* confirmQueued(payload);
      } else if (payload.type === "runtime_catalog_partial") {
        payload = {
          ...payload,
          catalog: yield* withServerCatalogChoices(
            payload.catalog,
            payload.scope.runtimeKind,
            readDisabledModels,
          ),
        };
      }
      yield* queueFeed.publish(
        payload,
        Effect.sync(() => {
          if (!isCurrent()) return;
          publish({ channel: "openducktor://agent-session-live-event", payload });
          observeLive(payload);
        }),
      );
    });

  const forward = (envelope: HostEventEnvelope): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      switch (envelope.channel) {
        case "openducktor://agent-session-live-event":
          return yield* forwardLive(envelope.payload);
        case "openducktor://runtime-changed":
        case "openducktor://usage-index-progress":
        case "openducktor://browser-event":
          if (kind === "remote") yield* authorizeEvent(envelope.payload);
          else if (referencesOtherRunner(resourceScope(envelope.payload).runnerIds, runnerId))
            return yield* runnerFailure(runnerId, "runner_mismatch");
          if (!isCurrent()) return;
          if (envelope.channel === "openducktor://usage-index-progress")
            publish({ ...envelope, payload: qualifyUsageProgress(runnerId, envelope.payload) });
          else if (envelope.channel === "openducktor://runtime-changed")
            publish({ ...envelope, payload: { ...envelope.payload, runnerId } });
          else publish({ ...envelope, payload: { ...envelope.payload, runnerId } });
          return;
        default:
          return yield* new HostValidationError({
            field: "channel",
            message: "A runner cannot publish a server event.",
          });
      }
    });

  const forwardReported = (item: HostEventEnvelope | "start" | "end"): Effect.Effect<void> =>
    withRunner(
      connection,
      Effect.suspend(() => {
        if (!isCurrent()) return Effect.void;
        if (item === "start") return Effect.sync(() => queueFeed.openBatch());
        if (item === "end") return queueFeed.closeBatch();
        return forward(item);
      }),
    ).pipe(
      Effect.catchCause((cause) =>
        reportFailure(
          new HostOperationError({
            operation: "runner.host-event.forward",
            message: `A host event of the runner did not reach the clients: ${causeMessage(cause)}`,
            cause,
          }),
        ),
      ),
    );
  // One consumer forwards the host events and the batch boundaries in their order. A pause can
  // wait for its queue write, so the later events wait in the queue behind it.
  const queue = Effect.runSync(Queue.unbounded<Effect.Effect<void>, Cause.Done>());
  Effect.runFork(
    Queue.takeAll(queue).pipe(
      Effect.flatMap((items) => Effect.all(items, { discard: true })),
      Effect.forever,
      // The queue fails only with `Done`, after `close` and the last event.
      Effect.ignore,
    ),
  );
  return {
    onHostEvent: (envelope) => {
      Queue.offerUnsafe(queue, forwardReported(envelope));
    },
    onHostEventBatch: (boundary) => {
      Queue.offerUnsafe(queue, forwardReported(boundary));
    },
    flush: () =>
      Effect.gen(function* () {
        const ready = Deferred.makeUnsafe<void>();
        if (Queue.offerUnsafe(queue, Effect.asVoid(Deferred.succeed(ready, undefined))))
          yield* Deferred.await(ready);
      }),
    close: () => {
      Queue.endUnsafe(queue);
    },
  };
};
