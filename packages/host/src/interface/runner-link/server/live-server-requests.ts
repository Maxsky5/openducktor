import type {
  AgentMessageQueueSnapshot,
  AgentSessionAuthorizedRoot,
  AgentSessionControlSummary,
  AgentSessionLiveEnvelope,
  AgentSessionResumeIntent,
  HostEventEnvelope,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import type {
  SESSION_AUTOMATION_SERVER_REQUESTS,
  SESSION_SERVER_REQUESTS,
} from "@openducktor/contracts/runner-link";
import { type Cause, Deferred, Effect, Queue } from "effect";
import {
  readOnlyRejectionWith,
  readSessionRolePolicies,
} from "../../../application/agent-sessions/session-role-policies";
import { createLiveChangeQueueFeed } from "../../../application/agent-sessions/server-message-queue-live";
import type { createSessionTurnPreparation } from "../../../application/agent-sessions/session-turn-preparation";
import type { WorkspaceAdmissionService } from "../../../application/workspaces/workspace-admission-service";
import {
  causeMessage,
  HostOperationError,
  type HostError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import type { OperationHandlers } from "../runner-link-operations";
import type { RunnerLinkServerSide } from "../../../ports/runner-link-channel-port";
import type { RuntimeProfileSessionsPort } from "../../../ports/runtime-profile-store-port";
import type { WorkspaceWorkflowPort } from "../../../ports/task-workflow-port";

/** The server requests of the live sessions of a runner. */
export type LiveServerRequestHandlers = OperationHandlers<
  typeof SESSION_SERVER_REQUESTS & typeof SESSION_AUTOMATION_SERVER_REQUESTS
>;

export type LiveServerRequestsInput = {
  readonly supportsSubagents: boolean;
  readonly readSessionRootRefs: (
    scope: RunnerWorkspaceRef,
  ) => Effect.Effect<AgentSessionAuthorizedRoot[], HostError>;
  readonly workspaceWorkflows: Pick<WorkspaceWorkflowPort, "sessionTaskWorkflow">;
  readonly profiles: Pick<RuntimeProfileSessionsPort, "findSessionProfileId">;
  readonly admission: Pick<
    WorkspaceAdmissionService,
    "acquireProcessStart" | "releaseProcessStart" | "checkProcessStart"
  >;
  /** The prompt settings of the read-only rejection text of a workflow approval. */
  readonly promptSettings: ReturnType<typeof createSessionTurnPreparation>["promptSettings"];
  readonly resumeSession: (
    intent: AgentSessionResumeIntent,
  ) => Effect.Effect<AgentSessionControlSummary, HostError>;
  readonly readAutoResumeEnabled: () => Effect.Effect<boolean, HostError>;
  /** The open workspaces of the server. The runner keeps their checkouts. */
  readonly listOpenWorkspaceIds: () => Effect.Effect<string[], HostError>;
};

/**
 * Serves the server data that the live sessions of a runner read, with the server services that
 * served them in one process.
 */
export const createLiveServerRequests = (
  input: LiveServerRequestsInput,
): LiveServerRequestHandlers => {
  return {
    "session.rootsRead": ({ scope }) =>
      input
        .readSessionRootRefs(scope)
        .pipe(
          Effect.map((roots) =>
            input.supportsSubagents ? roots : roots.filter((root) => !root.sessionScope.subagent),
          ),
        ),
    "session.policyRead": ({ workspaceId, sessions, includeRejection }) =>
      readSessionRolePolicies(
        input.workspaceWorkflows.sessionTaskWorkflow,
        workspaceId,
        sessions,
        input.supportsSubagents,
        includeRejection ? readOnlyRejectionWith(input.promptSettings) : undefined,
      ).pipe(Effect.map((reads) => ({ sessions: reads }))),
    "session.profileRead": (query) => input.profiles.findSessionProfileId(query),
    // The start counts while the call runs. A cancel of the runner or a closed link interrupts the
    // call, and the release runs.
    "admission.processStartHold": ({ workspaceId }, _signal, emit) =>
      Effect.acquireUseRelease(
        input.admission.acquireProcessStart(workspaceId),
        () => Effect.sync(() => emit?.({ type: "admitted" })).pipe(Effect.andThen(Effect.never)),
        () => Effect.sync(() => input.admission.releaseProcessStart(workspaceId)),
      ),
    "admission.processStartCheck": ({ workspaceId }) =>
      input.admission.checkProcessStart(workspaceId),
    "session.resume": ({ intent }) => input.resumeSession(intent),
    "settings.autoResumeRead": () =>
      input.readAutoResumeEnabled().pipe(Effect.map((enabled) => ({ enabled }))),
    "workspace.openScopesRead": () =>
      input.listOpenWorkspaceIds().pipe(Effect.map((workspaceIds) => ({ workspaceIds }))),
  };
};

/** The message queues of the server, which read the live changes of the runners. */
export type ForwardedMessageQueues = {
  listQueues(scope: RunnerWorkspaceRef): AgentMessageQueueSnapshot[];
  listRuns?: import("../../../application/subagents/subagent-coordinator").SubagentCoordinator["listRuns"];
  observeChanges(envelopes: ReadonlyArray<AgentSessionLiveEnvelope>): Effect.Effect<void>;
};

/** The forwarder of the host events of a runner. */
export type RunnerHostEventForwarder = Pick<
  RunnerLinkServerSide,
  "onHostEvent" | "onHostEventBatch"
> & {
  /** Waits for the events received through the last journal frame to reach their observers. */
  flush(): Effect.Effect<void>;
  /**
   * Takes no more host events. The forwarder forwards the events that it has, and reports their
   * failures, and then stops. Call it after the runner link closed.
   */
  close(): void;
};

/**
 * Republishes the host events of a runner for the clients of the server, one at a time in their
 * order. The message queues belong to the server, so it fills them in each live snapshot, and the
 * queues read each live change. A batch of the runner holds the live changes of one adapter batch,
 * and the queues read them as one batch. Then `observeLive` reads the published live change.
 */
export const createRunnerHostEventForwarder = ({
  publish,
  messageQueues,
  confirmQueued,
  observeLive,
  reportFailure,
}: {
  publish: (envelope: HostEventEnvelope) => void;
  messageQueues: ForwardedMessageQueues;
  confirmQueued?:
    | ((envelope: AgentSessionLiveEnvelope) => Effect.Effect<AgentSessionLiveEnvelope, HostError>)
    | undefined;
  observeLive: (envelope: AgentSessionLiveEnvelope) => void;
  reportFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void>;
}): RunnerHostEventForwarder => {
  const queueFeed = createLiveChangeQueueFeed(messageQueues);
  const forward = (envelope: HostEventEnvelope): Effect.Effect<void, HostError> => {
    if (envelope.channel !== "openducktor://agent-session-live-event")
      return Effect.sync(() => publish(envelope));
    return Effect.gen(function* () {
      let payload = envelope.payload;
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
      }
      yield* queueFeed.publish(
        payload,
        Effect.sync(() => {
          publish({ channel: envelope.channel, payload });
          observeLive(payload);
        }),
      );
    });
  };
  const forwardReported = (item: HostEventEnvelope | "start" | "end"): Effect.Effect<void> =>
    (item === "start"
      ? Effect.sync(() => queueFeed.openBatch())
      : item === "end"
        ? queueFeed.closeBatch()
        : Effect.suspend(() => forward(item))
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
        const done = Deferred.makeUnsafe<void>();
        if (Queue.offerUnsafe(queue, Deferred.succeed(done, undefined).pipe(Effect.asVoid)))
          yield* Deferred.await(done);
      }),
    close: () => {
      Queue.endUnsafe(queue);
    },
  };
};
