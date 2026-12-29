import {
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  type AgentSessionTranscriptEvent,
  isAcceptedUserMessage,
  readMessageSender,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Cause, Duration, Effect, Exit, type Fiber, FiberSet, Scope } from "effect";
import { causeChainMessage, type HostError } from "../../effect/host-errors";
import { createSerialGate } from "../../effect/serial-gate";
import type {
  AgentSessionComposerPredictionChange,
  AgentSessionLiveAdapterChange,
  AgentSessionLiveAdapterPort,
} from "../../ports/agent-session-live-adapter-port";
import type { AgentSessionLiveFaultLogger } from "./agent-session-live-envelope";
import type { createLiveWorkflowObservations } from "./live-workflow-observations";
import type { SerialLane } from "../../effect/serial-gate";

const SENDER_PREFIX = "[OpenDucktor:";
/** One prediction request waits at most this long, so a stalled runtime cannot block later turns. */
const PREDICTION_TIMEOUT = Duration.seconds(15);
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
/**
 * A whole text in parentheses or brackets is a placeholder, not a message. A sample that should
 * reply with nothing can copy one, such as the `(no output)` of an empty Codex command result.
 */
const PLACEHOLDER = /^(?:\(.*\)|\[.*\])$/s;

/**
 * The text that the composer can offer, or null. A prediction is plain text, so it cannot imitate
 * a sender note or repeat a message whose attachments it cannot carry.
 */
const readComposerPredictionText = (
  text: string | null,
  attachmentMessage: string | null,
): string | null => {
  const trimmed = text?.trim() ?? "";
  if (!LETTER_OR_NUMBER.test(trimmed)) return null;
  if (trimmed.startsWith(SENDER_PREFIX) || PLACEHOLDER.test(trimmed)) return null;
  if (attachmentMessage !== null && trimmed === attachmentMessage.trim()) return null;
  return trimmed;
};

/** The turn state of one root session. */
type SessionTurns = {
  ref: AgentSessionLiveRef;
  /** A turn runs. */
  running: boolean;
  /** The running turn has its first message, which decides it. A later steer changes nothing. */
  opened: boolean;
  /** A user message without a sender note started the running turn. */
  eligible: boolean;
  /** The text of the user message of the turn when it had attachments. */
  attachmentMessage: string | null;
  /** The key of the latest completed eligible turn, which can still get a prediction. */
  turnId: string | null;
  /** The execution episode and foreground turn of the last snapshot, or null before the first. */
  last: { episodeId: string | undefined; foreground: boolean } | null;
  child: boolean;
  goalActive: boolean;
  /** The last turn that got a request, so a repeated idle event sends no second one. */
  requestedTurnId: string | null;
};

type ComposerPredictionDependencies = {
  coordinator: SerialLane;
  observations: ReturnType<typeof createLiveWorkflowObservations>;
  /** Reads a session without the coordinator. Callers run it inside the coordinator. */
  readSession: (
    ref: AgentSessionLiveRef,
  ) => Effect.Effect<
    { type: "live"; session: AgentSessionLiveSnapshot } | { type: "missing" },
    HostError
  >;
  publishChanges: (
    changes: ReadonlyArray<AgentSessionLiveAdapterChange>,
  ) => Effect.Effect<void, HostError>;
  /** The live adapter of a session, or null when no runtime holds it. */
  resolveAdapter: (
    ref: AgentSessionLiveRef,
  ) => Effect.Effect<Pick<AgentSessionLiveAdapterPort, "predictNextPrompt"> | null, HostError>;
  faultLog: AgentSessionLiveFaultLogger;
};

/**
 * Owns the predicted next prompt of each live root session. Runtime adapters only report raw text
 * or answer a request. This module applies the setting, the turn rules, the text filters, and the
 * clears, and keeps the result in the live observations, which add it to each snapshot. It never
 * writes a transcript event, so the prediction changes no activity, history, or notification.
 */
export const createComposerPredictions = ({
  coordinator,
  observations,
  readSession,
  publishChanges,
  resolveAdapter,
  faultLog,
}: ComposerPredictionDependencies) => {
  // Off until the runner reads the saved setting or the server pushes it.
  let enabled = false;
  let stopped = false;
  const sessions = new Map<string, SessionTurns>();
  // One request at a time for each session. A queued request of an older turn skips itself.
  const requests = createSerialGate();
  const scope = Scope.makeUnsafe();
  const fibers = Effect.runSync(Scope.provide(FiberSet.make<void>(), scope));
  // Background work runs with the services of `initialize`.
  let runFork: <A, E>(effect: Effect.Effect<A, E>) => Fiber.Fiber<A, E> = Effect.runFork;

  /** Runs work after the current coordinator task. `dispose` interrupts it. */
  const runBackground = (operation: string, work: Effect.Effect<void, HostError>): void => {
    if (stopped) return;
    runFork(
      FiberSet.run(
        fibers,
        work.pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : faultLog(`${operation}: ${causeChainMessage(Cause.squash(cause))}`),
          ),
        ),
      ),
    );
  };

  const publish = (ref: AgentSessionLiveRef) =>
    runBackground(
      `Cannot publish the composer prediction of session '${ref.externalSessionId}'`,
      coordinator.run(
        Effect.gen(function* () {
          const observed = yield* readSession(ref);
          if (observed.type === "live")
            yield* publishChanges([{ type: "session_upsert", snapshot: observed.session }]);
        }),
      ),
    );

  const store = (ref: AgentSessionLiveRef, value: { turnId: string; text: string } | null) => {
    if (observations.composerPrediction(ref, value)) publish(ref);
  };

  const turnsOf = (ref: AgentSessionLiveRef): SessionTurns => {
    const key = agentSessionRefKey(ref);
    let turns = sessions.get(key);
    if (!turns) {
      turns = {
        ref,
        running: false,
        opened: false,
        eligible: false,
        attachmentMessage: null,
        turnId: null,
        last: null,
        child: false,
        goalActive: false,
        requestedTurnId: null,
      };
      sessions.set(key, turns);
    }
    return turns;
  };

  const startTurn = (turns: SessionTurns) => {
    turns.running = true;
    turns.opened = false;
    turns.eligible = false;
    turns.attachmentMessage = null;
    turns.turnId = null;
    store(turns.ref, null);
  };

  const forget = (ref: AgentSessionLiveRef) => {
    sessions.delete(agentSessionRefKey(ref));
    store(ref, null);
  };

  /** Stores a text for a turn when that turn is still the latest completed eligible turn. */
  const offer = (ref: AgentSessionLiveRef, text: string | null, turnId: string | null) => {
    const turns = sessions.get(agentSessionRefKey(ref));
    if (!enabled || !turns || turns.turnId === null) return;
    if (turnId !== null && turnId !== turns.turnId) return;
    const accepted = readComposerPredictionText(text, turns.attachmentMessage);
    store(ref, accepted === null ? null : { turnId: turns.turnId, text: accepted });
  };

  /** Asks the runtime for a prediction of a turn, after the running request of the session. */
  const request = (turns: SessionTurns, turnId: string) => {
    turns.requestedTurnId = turnId;
    const { ref } = turns;
    const key = agentSessionRefKey(ref);
    runBackground(
      `Cannot predict the next prompt of session '${ref.externalSessionId}'`,
      requests.run(
        key,
        Effect.gen(function* () {
          // A newer turn, a cleared session, or the setting turned off makes the request stale.
          if (!enabled || sessions.get(key) !== turns || turns.turnId !== turnId) return;
          const adapter = yield* resolveAdapter(ref);
          if (!adapter?.predictNextPrompt) return;
          const answer = yield* adapter
            .predictNextPrompt({ ref })
            .pipe(Effect.timeoutOption(PREDICTION_TIMEOUT));
          if (answer._tag === "None") return;
          yield* coordinator.run(Effect.sync(() => offer(ref, answer.value, turnId)));
        }),
      ),
    );
  };

  const endTurn = (
    turns: SessionTurns,
    event: Extract<AgentSessionTranscriptEvent, { type: "session_idle" | "session_turn_finished" }>,
  ) => {
    if (turns.running) {
      turns.running = false;
      const completed =
        event.turnOutcome === "completed" && turns.eligible && !turns.child && !turns.goalActive;
      turns.turnId = completed ? crypto.randomUUID() : null;
    }
  };

  const observeEvent = (event: AgentSessionTranscriptEvent) => {
    const ref = event.sessionRef;
    if (event.type === "session_finished") return forget(ref);
    if (isAcceptedUserMessage(event)) {
      const turns = turnsOf(ref);
      if (!turns.running) startTurn(turns);
      if (turns.opened) return;
      turns.opened = true;
      turns.eligible = event.origin === undefined && readMessageSender(event.message) === null;
      turns.attachmentMessage = event.parts.some((part) => part.kind === "attachment")
        ? event.message
        : null;
      return;
    }
    if (event.type === "session_started") {
      const turns = turnsOf(ref);
      if (!turns.running) startTurn(turns);
      return;
    }
    if (event.type === "session_turn_finished" || event.type === "session_idle") {
      const turns = sessions.get(agentSessionRefKey(ref));
      if (!turns) return;
      if (event.turnOutcome !== undefined) endTurn(turns, event);
      // A runtime refuses a sample while the session runs. A turn that leaves background work
      // ends with `session_turn_finished`, and the idle event after that work requests it.
      if (
        event.type === "session_idle" &&
        enabled &&
        !turns.running &&
        turns.turnId !== null &&
        turns.requestedTurnId !== turns.turnId
      )
        request(turns, turns.turnId);
    }
  };

  /** A new execution episode or a new foreground turn without a user message starts a turn. */
  const observeSnapshot = (snapshot: AgentSessionLiveSnapshot) => {
    const turns = turnsOf(snapshot.ref);
    const last = {
      episodeId: snapshot.executionEpisodeId,
      foreground: snapshot.foregroundTurnActive === true,
    };
    const previous = turns.last;
    turns.last = last;
    turns.child = snapshot.parentExternalSessionId !== undefined;
    turns.goalActive = snapshot.goal?.status === "active";
    if (
      previous !== null &&
      !turns.running &&
      (previous.episodeId !== last.episodeId || (!previous.foreground && last.foreground))
    )
      startTurn(turns);
  };

  /** Applies the setting. Turning it off clears every prediction at once. */
  const setEnabled = (next: boolean): Effect.Effect<void> =>
    Effect.sync(() => {
      enabled = next;
      if (!next) for (const ref of observations.composerPredictionRefs()) store(ref, null);
    });

  return {
    enabled: () => enabled,
    /**
     * Applies the saved setting, and runs later background work with the services of the caller.
     * A failed read keeps predictions off until the server pushes the setting.
     */
    initialize: <E>(readEnabled: Effect.Effect<boolean, E>): Effect.Effect<void, E> =>
      Effect.gen(function* () {
        runFork = Effect.runForkWith(yield* Effect.context<never>());
        yield* setEnabled(yield* readEnabled);
      }),
    setEnabled,
    /** Reads each published live envelope, inside the coordinator. Restored history is ignored. */
    observe: (envelope: AgentSessionLiveEnvelope) => {
      if (envelope.type === "transcript_event") {
        if (envelope.provenance !== "baseline") observeEvent(envelope.event);
      } else if (envelope.type === "session_upsert") observeSnapshot(envelope.session);
      else if (envelope.type === "session_removed") forget(envelope.ref);
    },
    /** Takes the pushed text of a runtime, inside the coordinator. */
    accept: (change: AgentSessionComposerPredictionChange) => offer(change.ref, change.text, null),
    /**
     * Clears the prediction of a session that a control stops, forks, or releases. The change is
     * synchronous, so a control that runs inside the coordinator cannot wait for it. The snapshot
     * publishes in a later coordinator task.
     */
    clear: (ref: AgentSessionLiveRef): Effect.Effect<void> =>
      Effect.sync(() => {
        const turns = sessions.get(agentSessionRefKey(ref));
        if (turns) turns.turnId = null;
        store(ref, null);
      }),
    /** Interrupts the running requests and publications before the runtimes stop. */
    dispose: (): Effect.Effect<void> =>
      Effect.suspend(() => {
        stopped = true;
        return Scope.close(scope, Exit.void);
      }),
  };
};
