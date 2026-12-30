import { inMemoryQueuePersistence } from "./in-memory-queue-persistence";
import type {
  AcceptedAgentInput,
  AcceptedAgentUserMessage,
  AgentMessageQueueAction,
  AgentMessageSubmitInput,
  AgentQueuedMessage,
  AgentSessionActivity,
  AgentSessionControlSendInput,
  AgentSessionLiveEnvelope,
  AgentSessionLiveSnapshot,
  AgentSessionUserMessagePart,
  AgentUserMessageDelivery,
} from "@openducktor/contracts";
import { goalCommandParts } from "@openducktor/contracts";
import {
  type AgentDeliveryAvailability,
  AgentSessionMessageAcceptanceUnknownError,
  AgentSessionTurnActiveError,
} from "@openducktor/core";
import { Effect } from "effect";
import type { HostError } from "../../../effect/host-errors";
import {
  AgentSessionAcceptanceUnknownError,
  AgentSessionBusyError,
  AgentSessionMessageAcceptedError,
} from "../../../ports/agent-session-send-error";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  createAgentMessageDeliveryService,
  type AgentMessageDeliveryDependencies,
} from "../agent-message-delivery-service";
import { liveSessionSnapshot } from "../../../test-support/live-session-fixture";

/** The workspace checkout of the harness session. */
export const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace-1" };
export const ref = {
  ...scope,
  runtimeKind: "codex" as const,
  workingDirectory: "/repo",
  externalSessionId: "session-1",
};
export const target = {
  ...ref,
  sessionScope: { kind: "repository" as const, workspaceId: "workspace-1" },
};
export const slashCommand: AgentSessionUserMessagePart = {
  kind: "slash_command",
  command: { id: "compact", trigger: "compact", title: "Compact", hints: [] },
};

type TranscriptEvent = Extract<AgentSessionLiveEnvelope, { type: "transcript_event" }>["event"];
/** `command_without_turn`: the runtime accepts a command that ends no turn, like `/goal pause`. */
type SendResult = "accept" | "command_without_turn" | "busy" | "unknown" | HostError;

const timestamp = "2026-10-08T10:00:00.000Z";

const accepted = (input: AgentSessionControlSendInput): AcceptedAgentUserMessage => ({
  type: "user_message",
  externalSessionId: input.externalSessionId,
  timestamp,
  messageId: `message-${input.parts[0]?.kind === "text" ? input.parts[0].text : "other"}`,
  message: input.parts[0]?.kind === "text" ? input.parts[0].text : "",
  parts: [],
  state: "read",
});

/** The runtime took the message, but the host could not record it. */
export const acceptedThenFailed = (text: string, delivery: AgentUserMessageDelivery) =>
  new AgentSessionMessageAcceptedError(
    {
      sessionRef: ref,
      acceptedMessage: accepted({ ...target, parts: [{ kind: "text", text }], delivery }),
      stage: "record_message",
    },
    new Error("Save failed."),
  );

/** A live session state. A blocked session waits for an answer to an approval. */
export const sessionState = ({
  activity,
  blocked = false,
  foregroundTurnActive,
  statusUnavailableReason,
  goal,
}: {
  readonly activity: AgentSessionActivity;
  readonly blocked?: boolean;
  readonly foregroundTurnActive?: boolean;
  readonly statusUnavailableReason?: string;
  readonly goal?: AgentSessionLiveSnapshot["goal"];
}): AgentSessionLiveSnapshot => {
  const snapshot = liveSessionSnapshot(ref, {
    activity,
    pendingApprovals: blocked
      ? [{ requestId: "approval-1", requestType: "command_execution", title: "Run tests" }]
      : [],
  });
  if (foregroundTurnActive !== undefined) snapshot.foregroundTurnActive = foregroundTurnActive;
  if (statusUnavailableReason !== undefined)
    snapshot.statusUnavailableReason = statusUnavailableReason;
  if (goal) snapshot.goal = goal;
  return snapshot;
};

const transcript = <Event extends TranscriptEvent>(event: Event) => ({
  type: "transcript_event" as const,
  event,
});

export const turnEnd = (turnOutcome?: "completed" | "interrupted" | "failed") => {
  const event: Extract<TranscriptEvent, { type: "session_idle" }> = {
    type: "session_idle",
    externalSessionId: ref.externalSessionId,
    timestamp,
    sessionRef: ref,
  };
  if (turnOutcome) event.turnOutcome = turnOutcome;
  return transcript(event);
};

export const turnError = (
  message: string,
  fields: Partial<Extract<TranscriptEvent, { type: "turn_error" }>> = {},
) =>
  transcript({
    type: "turn_error",
    externalSessionId: ref.externalSessionId,
    timestamp,
    message,
    sessionRef: ref,
    ...fields,
  });

export const foregroundEnd = (turnOutcome: "completed" | "interrupted" | "failed" = "completed") =>
  transcript({
    type: "session_turn_finished",
    externalSessionId: ref.externalSessionId,
    timestamp,
    sessionRef: ref,
    completionId: crypto.randomUUID(),
    messageIds: [],
    turnOutcome,
  });

export const editIdOf = (entry: AgentQueuedMessage | undefined): string =>
  entry?.state === "editing" ? entry.editId : "missing";

export const failureOf = (promise: Promise<unknown>): Promise<Error | null> =>
  promise.then(
    () => null,
    (error: Error) => error,
  );

const sendFailure = (
  result: Exclude<SendResult, "accept" | "command_without_turn">,
  input: AgentSessionControlSendInput,
) => {
  if (result === "busy") {
    return new AgentSessionBusyError({
      message: "A turn is running.",
      cause: new AgentSessionTurnActiveError(input.externalSessionId),
    });
  }
  if (result === "unknown") {
    const { messageId } = accepted(input);
    return new AgentSessionAcceptanceUnknownError({
      message: "Connection closed.",
      messageId,
      cause: new AgentSessionMessageAcceptanceUnknownError({
        externalSessionId: input.externalSessionId,
        messageId,
        cause: new Error("Connection closed."),
      }),
    });
  }
  return result;
};

/**
 * Runs the delivery service with a scripted runtime. Each send takes the next result from
 * `outcomes`, or accepts the message when none is left. Background work waits for
 * `runBackground`.
 */
export const createHarness = (
  steering: AgentDeliveryAvailability = { available: true },
  persistence: AgentMessageDeliveryDependencies["persistence"] = inMemoryQueuePersistence(),
  moving?: AgentMessageDeliveryDependencies["moving"],
) => {
  const calls: { readonly input: AgentSessionControlSendInput }[] = [];
  const outcomes: SendResult[] = [];
  const envelopes: AgentSessionLiveEnvelope[] = [];
  const background: Effect.Effect<void, import("../../../effect/host-errors").HostError>[] = [];
  let observedState: Parameters<typeof sessionState>[0] = { activity: "idle" };
  let onSend: (() => void) | null = null;
  const service = createAgentMessageDeliveryService({
    persistence,
    ...(moving && { moving }),
    submissionFingerprint: JSON.stringify,
    runOperation: (_target, effect) => effect,
    commitQueueResume: (commit) => Effect.sync(commit),
    prepareQueueResume: () => Effect.void,
    prepare: (content) => Effect.succeed(content),
    send: (input) =>
      Effect.suspend((): Effect.Effect<AcceptedAgentInput, HostError> => {
        calls.push({ input });
        onSend?.();
        const result = outcomes.shift() ?? "accept";
        if (result === "accept") return Effect.succeed(accepted(input));
        if (result === "command_without_turn")
          return Effect.succeed({ type: "command_accepted" as const, commandName: "goal" });
        return Effect.fail(sendFailure(result, input));
      }),
    steeringAvailability: () => Effect.succeed(steering),
    publish: (envelope) => envelopes.push(envelope),
    runInBackground: (effect) => background.push(effect),
    now: () => "2026-10-08T09:00:00.000Z",
  });
  const submitParts = (
    submissionId: string,
    parts: AgentMessageSubmitInput["parts"],
    mode: AgentMessageSubmitInput["mode"] = "default",
  ) =>
    Effect.runPromise(
      service.submit({
        ...target,
        submissionId,
        mode,
        parts,
      }),
    );
  const userMessage = (
    messageId: string,
    submissionId?: string,
    state: "pending" | "read" = "read",
  ) => {
    const event: Extract<TranscriptEvent, { type: "user_message" }> = {
      type: "user_message",
      externalSessionId: ref.externalSessionId,
      timestamp,
      sessionRef: ref,
      messageId,
      message: "first",
      parts: [{ kind: "text", text: "first" }],
      state,
    };
    if (submissionId) event.submissionId = submissionId;
    const receipt = transcript(event);
    Effect.runSync(service.observeChanges([receipt]));
    return receipt;
  };
  return {
    calls,
    envelopes,
    outcomes,
    service,
    submitParts,
    userMessage,
    submit: (text: string, mode: AgentMessageSubmitInput["mode"] = "default") =>
      submitParts(`submission-${text}`, [{ kind: "text", text }], mode),
    submitGoal: (argument: string) =>
      submitParts(`submission-goal-${argument}`, goalCommandParts(argument)),
    manage: (action: AgentMessageQueueAction) =>
      Effect.runPromise(service.manage({ ...target, action })),
    runBackground: async () => {
      while (background.length > 0) {
        const next = background.shift();
        if (next) await Effect.runPromise(next);
      }
    },
    setOnSend: (callback: () => void) => {
      onSend = callback;
    },
    stop: (stopRef: typeof ref = ref) => Effect.runSync(service.pauseForStop(stopRef)),
    idle: () =>
      Effect.runSync(
        service.observeChanges([
          { type: "session_upsert", session: sessionState({ ...observedState, activity: "idle" }) },
          turnEnd("completed"),
        ]),
      ),
    upsertSession: (state: Parameters<typeof sessionState>[0]) => {
      observedState = state;
      Effect.runSync(
        service.observeChanges([{ type: "session_upsert", session: sessionState(state) }]),
      );
    },
    queueTexts: () =>
      service
        .listQueues(scope)
        .flatMap((queue) =>
          queue.entries.map((entry) =>
            entry.parts[0]?.kind === "text" ? `${entry.parts[0].text}:${entry.state}` : "",
          ),
        ),
    pause: () => service.listQueues(scope)[0]?.pause?.message ?? null,
    sentTexts: () =>
      calls.map(({ input }) =>
        input.parts[0]?.kind === "text"
          ? `${input.parts[0].text}:${input.delivery}`
          : `/${input.parts[0]?.kind === "slash_command" ? input.parts[0].command.trigger : ""}:${input.delivery}`,
      ),
  };
};

export type DeliveryHarness = ReturnType<typeof createHarness>;
