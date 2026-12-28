import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { CodexAppServerError } from "../../ports/codex-app-server-port";
import { type CodexSessionTarget, readCodexThread } from "./codex-thread-lookup";
import { findActiveCodexTurnId } from "./codex-turn-lookup";

const requireExactThread = (input: CodexSessionTarget) =>
  Effect.gen(function* () {
    const thread = yield* readCodexThread(
      input.codexAppServer,
      input.runtimeId,
      input.externalSessionId,
    );
    if (yield* input.directoriesMatch(thread.cwd, input.workingDirectory)) {
      return thread;
    }
    return yield* Effect.fail(
      new HostOperationError({
        operation: "codexSessionStop.requireExactThread",
        message: "Codex session stop could not find the target thread for the session.",
        details: {
          runtimeId: input.runtimeId,
          externalSessionId: input.externalSessionId,
          workingDirectory: input.workingDirectory,
        },
      }),
    );
  });

/** Interrupts the running turn. Returns its ID, or undefined when no turn runs. */
export const stopCodexSession = (
  input: CodexSessionTarget,
): Effect.Effect<string | undefined, CodexAppServerError> =>
  Effect.gen(function* () {
    const thread = yield* requireExactThread(input);
    if (thread.status.type !== "active") return undefined;
    const turnId = yield* findActiveCodexTurnId(input.codexAppServer, input.runtimeId, thread.id);
    if (turnId === null) {
      return undefined;
    }
    yield* input.codexAppServer.request({
      runtimeId: input.runtimeId,
      method: "turn/interrupt",
      params: { threadId: thread.id, turnId },
    });
    return turnId;
  });
