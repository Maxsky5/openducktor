import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { CodexAppServerError, CodexAppServerPort } from "../../ports/codex-app-server-port";
import { readCodexThread } from "./codex-thread-lookup";
import { findActiveCodexTurnId } from "./codex-turn-lookup";
import type { CodexDirectoryMatcher } from "./codex-directory-identity";

export type CodexSessionStopInput = {
  codexAppServer: Pick<CodexAppServerPort, "request">;
  directoriesMatch: CodexDirectoryMatcher;
  runtimeId: string;
  externalSessionId: string;
  workingDirectory: string;
};

export type CodexSessionStopError = CodexAppServerError;

const requireExactThread = (input: CodexSessionStopInput) =>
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
  input: CodexSessionStopInput,
): Effect.Effect<string | undefined, CodexSessionStopError> =>
  Effect.gen(function* () {
    const thread = yield* requireExactThread(input);
    if (thread.status.type === "idle" || thread.status.type === "notLoaded") {
      return undefined;
    }
    if (thread.status.type === "systemError") {
      return undefined;
    }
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
