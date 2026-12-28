import { Effect } from "effect";
import { z } from "zod";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { CodexAppServerError, CodexSessionStatus } from "../../ports/codex-app-server-port";
import { type CodexSessionTarget, readCodexThread } from "./codex-thread-lookup";

const threadReadErrorDetailsSchema = z.object({ method: z.literal("thread/read") });

const isCodexThreadNotFoundError = (cause: CodexAppServerError): boolean => {
  if (!(cause instanceof HostOperationError)) {
    return false;
  }
  return (
    threadReadErrorDetailsSchema.safeParse(cause.details).success &&
    cause.message.toLowerCase().includes("not found")
  );
};

const isLiveCodexThreadStatus = (
  statusType: CodexSessionStatus,
): Effect.Effect<boolean, HostValidationError<never>> => {
  switch (statusType) {
    case "active":
      return Effect.succeed(true);
    // Codex reports systemError only for a loaded thread with no running turn or pending request.
    case "systemError":
    case "idle":
    case "notLoaded":
      return Effect.succeed(false);
    default: {
      const unhandledStatus: never = statusType;
      return Effect.fail(
        new HostValidationError({
          message: `Unsupported Codex thread status: ${String(unhandledStatus)}`,
        }),
      );
    }
  }
};

export const probeCodexSessionStatus = (
  input: CodexSessionTarget,
): Effect.Effect<
  {
    supported: boolean;
    hasLiveSession: boolean;
  },
  CodexAppServerError
> =>
  Effect.gen(function* () {
    const threadResult = yield* Effect.result(
      readCodexThread(input.codexAppServer, input.runtimeId, input.externalSessionId),
    );
    if (threadResult._tag === "Failure") {
      if (isCodexThreadNotFoundError(threadResult.failure)) {
        return { supported: true, hasLiveSession: false };
      }
      return yield* Effect.fail(threadResult.failure);
    }
    const thread = threadResult.success;
    // A thread that is not live cannot block cleanup, even after its directory is deleted.
    if (!(yield* isLiveCodexThreadStatus(thread.status.type))) {
      return { supported: true, hasLiveSession: false };
    }
    return {
      supported: true,
      hasLiveSession: yield* input.directoriesMatch(thread.cwd, input.workingDirectory),
    };
  });
