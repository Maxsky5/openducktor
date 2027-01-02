import { SessionOperationError } from "../../ports/session-operation-error";
import type {
  AgentSessionControlSummary,
  AgentSessionLiveRef,
  AgentSessionUserMessagePart,
  SessionLaunchResult,
} from "@openducktor/contracts";
import { agentSessionRefsEqual, sessionLaunchFailureMessage } from "@openducktor/core";
import { Cause, Deferred, Effect, Exit, Fiber, Result } from "effect";
import {
  ensureSentence,
  errorMessage,
  type HostError,
  HostValidationError,
} from "../../effect/host-errors";
import { createSerialGate } from "../../effect/serial-gate";
import {
  AgentSessionMessageAcceptedError,
  AgentSessionCommandAcceptedError,
  AgentSessionMessageRejectedError,
} from "../../ports/agent-session-send-error";
import type { SessionLaunchRuntimePort } from "../../ports/session-launch-runtime-port";
import type { SessionLaunchContext, SessionLaunchService } from "./session-launch-types";
import { toControlSessionRef } from "./task-workflow-session-storage";
import {
  CurrentStartupProgress,
  startupFailure,
  updateStartup,
  stopStartupSession,
} from "./session-startup-progress";

type Attempt<Request, Result extends SessionLaunchResult> = {
  id: string;
  request: Request;
  result: Result;
  target?: AgentSessionLiveRef;
  session?: {
    ref: AgentSessionLiveRef;
    summary: AgentSessionControlSummary;
    /** Cancellation stops a session that this launch created, not a reused session. */
    created: boolean;
  };
  ownershipSaved: boolean;
  /** This launch holds its session as running, so settlement must release it. */
  held: boolean;
  /**
   * A prepared instruction or failed first send. `unsent` keeps the instruction before delivery
   * starts or when the runtime did not get it or rejected it. `uncertain` means that the runtime
   * can have accepted it, for example before a timeout.
   */
  delivery?:
    | { kind: "unsent"; instruction: AgentSessionUserMessagePart[] | undefined }
    | { kind: "uncertain" };
  canceled: boolean;
  /**
   * Stop or launch cleanup already asked the runtime to stop the session, so settlement does not.
   */
  stopRequested: boolean;
  stopFailure?: string;
  done: Deferred.Deferred<Result>;
  worker?: Fiber.Fiber<void>;
};

/**
 * Runs each launch in a host worker, one at a time for each owner key. Interrupting a caller only
 * stops its wait for the result. Shutdown interrupts the workers and waits for their cleanup. The
 * host keeps no launch after it settles.
 */
export const createSessionLaunchService = <Request, Result extends SessionLaunchResult>(deps: {
  runtime: Pick<
    SessionLaunchRuntimePort,
    "holdWorkflowLaunch" | "stopSession" | "reportLaunchFailure"
  >;
  /** The result before the launch runs. A request that cannot launch fails here. */
  initial: (request: Request) => Effect.Effect<Result, HostValidationError>;
  unconfirmedDeliveryError?: (request: Request) => HostError | undefined;
  key: (request: Request) => string;
  target?: (request: Request) => AgentSessionLiveRef | undefined;
  run: (context: SessionLaunchContext<Request, Result>) => Effect.Effect<unknown, unknown>;
}): SessionLaunchService<Request, Result> => {
  const active = new Set<Attempt<Request, Result>>();
  const owners = createSerialGate();
  let closing = false;
  const assertCurrent = (attempt: Attempt<Request, Result>) => {
    if (attempt.canceled || closing) throw invalid("Session launch was canceled.");
  };
  const checkCanceled = (attempt: Attempt<Request, Result>) =>
    Effect.suspend(() =>
      attempt.canceled ? Effect.fail(invalid("Session launch was canceled.")) : Effect.void,
    );
  const contextFor = (
    attempt: Attempt<Request, Result>,
  ): SessionLaunchContext<Request, Result> => ({
    request: attempt.request,
    targetSession: (ref) => {
      attempt.target = ref;
    },
    createdSession: (workspaceId, summary, { hold }) =>
      Effect.suspend(() => {
        const ref = toControlSessionRef(workspaceId, summary);
        attempt.session = { ref, summary, created: true };
        if (!hold) return Effect.void;
        // Settlement also releases a hold that failed after it was taken.
        attempt.held = true;
        return deps.runtime.holdWorkflowLaunch(ref, true);
      }),
    forgetSession: () => {
      delete attempt.session;
      attempt.held = false;
    },
    isUnsent: () => attempt.delivery?.kind === "unsent",
    reusedSession: (workspaceId, summary) => {
      attempt.session = { ref: toControlSessionRef(workspaceId, summary), summary, created: false };
      attempt.ownershipSaved = true;
    },
    ownershipSaved: () => {
      attempt.ownershipSaved = true;
    },
    keepInstruction: (instruction) => {
      attempt.delivery = { kind: "unsent", instruction };
    },
    setResultFields: (fields) => {
      Object.assign(attempt.result, fields);
    },
    skip: (reason) => {
      attempt.result.status = "skipped";
      attempt.result.skipReason = reason;
    },
    checkCanceled: () => checkCanceled(attempt),
    assertCurrent: () => assertCurrent(attempt),
    stopSession: (ref) =>
      Effect.suspend(() => {
        attempt.stopRequested = true;
        return deps.runtime.stopSession(ref).pipe(
          Effect.tapError((failure) =>
            Effect.sync(() => {
              attempt.stopFailure = failure.message;
            }),
          ),
        );
      }),
    send: (instruction, deliver) =>
      Effect.gen(function* () {
        yield* checkCanceled(attempt);
        yield* updateStartup((progress) => {
          progress.instruction({ state: "submitting" });
          progress.step({
            id: "instruction",
            label: "Send first message",
            state: "running",
          });
        });
        delete attempt.delivery;
        let sent = false;
        let queueState: "queued" | "acceptance_unknown" | undefined;
        // The send stays interruptible, so shutdown does not wait for a slow runtime.
        const delivered = yield* Effect.result(
          deliver({
            assertCurrent: () => assertCurrent(attempt),
            onSent: () => {
              sent = true;
            },
            onQueued: (state) => {
              queueState = state;
            },
            launchHold: attempt.held,
          }),
        );
        const unconfirmedError =
          delivered._tag === "Success" && queueState === "acceptance_unknown"
            ? deps.unconfirmedDeliveryError?.(attempt.request)
            : undefined;
        const reply = unconfirmedError ? Result.fail(unconfirmedError) : delivered;
        if (reply._tag === "Success") {
          if (reply.success) attempt.result.acceptedMessage = reply.success;
          yield* updateStartup((progress) => {
            progress.instruction({ state: reply.success ? "accepted" : "queued" });
            progress.step({
              id: "instruction",
              label: "Send first message",
              state: "completed",
              details: [
                reply.success
                  ? "The runtime accepted the instruction."
                  : "The instruction is in the message queue.",
              ],
            });
          });
          return;
        }
        const failure =
          reply.failure instanceof SessionOperationError ? reply.failure.cause : reply.failure;
        if (
          reply.failure instanceof SessionOperationError &&
          reply.failure.observation.acceptedInput
        )
          attempt.result.acceptedMessage = reply.failure.observation.acceptedInput;
        else if (failure instanceof AgentSessionMessageAcceptedError)
          attempt.result.acceptedMessage = failure.failure.acceptedMessage;
        else if (failure instanceof AgentSessionCommandAcceptedError)
          attempt.result.acceptedMessage = failure.failure.acceptedCommand;
        else if (queueState !== "queued")
          attempt.delivery =
            queueState !== "acceptance_unknown" &&
            (!sent || failure instanceof AgentSessionMessageRejectedError)
              ? { kind: "unsent", instruction }
              : { kind: "uncertain" };
        yield* updateStartup((progress) => {
          if (attempt.result.acceptedMessage) progress.instruction({ state: "accepted" });
          else if (queueState === "queued") progress.instruction({ state: "queued" });
          else if (attempt.delivery?.kind === "unsent") progress.instruction({ state: "not_sent" });
          else progress.instruction({ state: "unknown" });
          progress.step({
            id: "instruction",
            label: "Send first message",
            state: "failed",
            failure: startupFailure("instruction", errorMessage(reply.failure)),
          });
        });
        return yield* Effect.fail(reply.failure);
      }),
  });
  const settle = (attempt: Attempt<Request, Result>, work: Effect.Effect<unknown, unknown>) =>
    // An interruption stops only the work. Cleanup and the result still complete.
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const result = attempt.result;
        const outcome = yield* Effect.exit(restore(work));
        yield* updateStartup((progress) => progress.phase("settling"));
        const cleanupErrors: string[] = attempt.stopFailure ? [attempt.stopFailure] : [];
        if (attempt.session) {
          if (attempt.held) {
            const released = yield* Effect.result(
              deps.runtime.holdWorkflowLaunch(attempt.session.ref, false),
            );
            if (released._tag === "Failure") cleanupErrors.push(released.failure.message);
          }
          // A Stop can reach the runtime before the accepted first instruction starts its turn.
          const stopAfterCancel =
            result.acceptedMessage !== undefined ||
            (attempt.session.created && !attempt.stopRequested);
          if (attempt.canceled && stopAfterCancel) {
            const stopped = yield* Effect.result(
              stopStartupSession(
                attempt.session.ref,
                deps.runtime.stopSession(attempt.session.ref),
              ),
            );
            if (stopped._tag === "Failure") cleanupErrors.push(stopped.failure.message);
          }
        }
        if (outcome._tag === "Failure") {
          result.status = attempt.canceled ? "canceled" : "failed";
          const message = errorMessage(Cause.squash(outcome.cause));
          result.failure = {
            message:
              attempt.delivery?.kind === "uncertain"
                ? `${ensureSentence(message)} ${UNCERTAIN_SEND_GUIDANCE}`
                : message,
            cleanupErrors,
          };
        } else if (result.status !== "skipped") {
          if (attempt.canceled) result.status = "canceled";
          else if (cleanupErrors.length > 0) result.status = "failed";
          else result.status = "completed";
          // A failed stop can leave a created session running, so a canceled launch reports it too.
          if (cleanupErrors.length > 0)
            result.failure = { message: "Session launch cleanup failed.", cleanupErrors };
        }
        if (attempt.session && attempt.ownershipSaved) result.session = attempt.session.summary;
        if (
          result.status === "failed" &&
          attempt.ownershipSaved &&
          attempt.delivery?.kind === "unsent" &&
          attempt.delivery.instruction !== undefined
        )
          result.unsentInstruction = attempt.delivery.instruction;
        // The caller can leave before settlement, so the saved session must show the failure.
        if (attempt.session && result.session && result.status === "failed" && result.failure) {
          const reported = yield* Effect.result(
            deps.runtime.reportLaunchFailure(
              attempt.session.ref,
              launchFailureNotice(result, result.failure),
            ),
          );
          if (reported._tag === "Failure")
            result.failure.cleanupErrors.push(reported.failure.message);
          else if (reported.success !== null) result.failure.noticeId = reported.success;
        }
        yield* updateStartup((progress) => {
          if (result.status === "canceled" || result.status === "failed")
            progress.settle(result.status, result.failure?.message);
          else progress.settle("completed", result.failure?.message);
          result.startupProgress = progress.snapshot();
        });
        yield* Deferred.succeed(attempt.done, structuredClone(result));
      }),
    );
  const admit = (request: Request) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        if (closing)
          return yield* invalid(
            "The host is shutting down. It does not accept new session launches.",
          );
        const attempt: Attempt<Request, Result> = {
          id: crypto.randomUUID(),
          request,
          result: yield* deps.initial(request),
          ownershipSaved: false,
          held: false,
          canceled: false,
          stopRequested: false,
          done: Deferred.makeUnsafe<Result>(),
        };
        const target = deps.target?.(request);
        if (target) attempt.target = target;
        active.add(attempt);
        const progress = yield* CurrentStartupProgress;
        const ownerKey = deps.key(request);
        if (owners.isActive(ownerKey)) {
          progress?.phase("waiting");
          progress?.step({
            id: "waiting",
            label: "Wait for earlier session action",
            state: "waiting",
          });
        }
        attempt.worker = yield* Effect.forkDetach(
          owners
            .run(
              ownerKey,
              settle(
                attempt,
                Effect.sync(() => {
                  progress?.phase("running");
                  if (progress?.snapshot().steps.some((step) => step.id === "waiting"))
                    progress.step({
                      id: "waiting",
                      label: "Wait for earlier session action",
                      state: "completed",
                    });
                }).pipe(Effect.andThen(deps.run(contextFor(attempt)))),
              ),
            )
            .pipe(
              Effect.onExit((exit) =>
                Effect.sync(() => active.delete(attempt)).pipe(
                  // Settlement completes the result. This reports a worker that shutdown
                  // interrupted while it waited in the queue.
                  Effect.andThen(
                    Exit.isFailure(exit)
                      ? Deferred.failCause(attempt.done, exit.cause)
                      : Effect.void,
                  ),
                ),
              ),
              Effect.asVoid,
            ),
        );
        const settled = Deferred.await(attempt.done);
        return {
          settled,
          cancelAndWait: () => {
            attempt.canceled = true;
            return settled;
          },
        };
      }),
    );
  return {
    activeLaunches: () =>
      [...active]
        .filter((attempt) => !Deferred.isDoneUnsafe(attempt.done))
        .map((attempt) => ({
          id: attempt.id,
          request: attempt.request,
          session: attempt.session?.ref ?? attempt.target,
          cancel: () => {
            attempt.canceled = true;
          },
          settled: Deferred.await(attempt.done).pipe(Effect.asVoid),
        })),
    admit,
    launch: (request) => admit(request).pipe(Effect.flatMap((handle) => handle.settled)),
    cancelSessionLaunches: (ref) => {
      for (const attempt of active) {
        const target = attempt.session?.ref ?? attempt.target;
        if (target && agentSessionRefsEqual(target, ref)) {
          attempt.canceled = true;
          // The Stop command stops the native session.
          attempt.stopRequested = true;
        }
      }
    },
    shutdown: () =>
      Effect.gen(function* () {
        closing = true;
        const running = [...active];
        for (const attempt of running) attempt.canceled = true;
        // Workers can still need runtimes and the task store, which later shutdown steps stop.
        yield* Effect.forEach(
          running,
          (attempt) =>
            (attempt.worker ? Fiber.interrupt(attempt.worker) : Effect.void).pipe(
              // A worker that shutdown interrupts before it starts never runs its exit handler.
              Effect.andThen(Effect.sync(() => active.delete(attempt))),
              Effect.andThen(Deferred.interrupt(attempt.done)),
            ),
          { discard: true },
        );
      }),
  };
};

const UNCERTAIN_SEND_GUIDANCE =
  "The runtime can have received the first instruction. Inspect the session before you send it again.";

const invalid = (message: string) => new HostValidationError({ field: "sessionLaunch", message });

const launchFailureNotice = (
  result: SessionLaunchResult,
  failure: NonNullable<SessionLaunchResult["failure"]>,
): string => {
  const cause = sessionLaunchFailureMessage(failure);
  if (result.acceptedMessage)
    return `The session received its first instruction, but its launch failed: ${cause}`;
  if (result.unsentInstruction)
    return `The runtime did not accept the first instruction: ${ensureSentence(cause)} Start the launch again or send a new message in this session.`;
  return `The session launch failed: ${cause}`;
};
