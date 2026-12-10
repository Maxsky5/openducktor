import type { AgentSessionControlStopInput, AgentSessionLiveRef } from "@openducktor/contracts";
import { Effect, Fiber } from "effect";
import { errorMessage, HostOperationError, type HostError } from "../../effect/host-errors";
import type { createSessionOperationOwner } from "./session-operation-owner";

export const createSessionStop =
  ({
    canonicalizeRepoPath,
    owner,
    cancelModelUpdate,
    pauseForStop,
    stopRuntime,
  }: {
    canonicalizeRepoPath: (repoPath: string) => Effect.Effect<string, HostError>;
    owner: ReturnType<typeof createSessionOperationOwner>;
    cancelModelUpdate: (ref: AgentSessionLiveRef) => void;
    pauseForStop: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
    stopRuntime: (input: AgentSessionControlStopInput) => Effect.Effect<void, HostError>;
  }) =>
  (
    input: AgentSessionControlStopInput,
    options?: { onValidated: (ref: AgentSessionLiveRef) => void },
  ) =>
    owner.supervise(
      Effect.gen(function* () {
        const repoPath = yield* canonicalizeRepoPath(input.repoPath);
        const ref = { ...input, repoPath };
        const root = yield* owner.root(ref);
        owner.cancel(ref);
        cancelModelUpdate(ref);
        options?.onValidated(ref);
        const pauseWrite = yield* Effect.forkChild(Effect.result(pauseForStop(ref)), {
          startImmediately: true,
        });
        const stopped = yield* Effect.result(
          owner.run(
            { ...ref, sessionScope: root.sessionScope },
            "stop",
            stopRuntime(ref).pipe(
              Effect.tap(() => owner.controlAccepted()),
              Effect.andThen(owner.requireStopSettled(ref)),
            ),
          ),
        );
        const paused = yield* Fiber.join(pauseWrite);
        if (paused._tag === "Success") {
          if (stopped._tag === "Failure") return yield* stopped.failure;
          return;
        }
        const stopMessage =
          stopped._tag === "Failure" ? errorMessage(stopped.failure) : "The runtime stopped";
        return yield* new HostOperationError({
          operation: "session.stop",
          message: `${stopMessage}. Could not save the queue pause. ${errorMessage(paused.failure)}`,
          cause: paused.failure,
        });
      }),
    );
