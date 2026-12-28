import {
  parseCodexAppServerRequestResult,
  type CodexAppServerThread,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { CodexAppServerError, CodexAppServerPort } from "../../ports/codex-app-server-port";
import type { CodexDirectoryMatcher } from "./codex-directory-identity";

type CodexThreadReaderPort = Pick<CodexAppServerPort, "request">;

/** One session of a runtime, whose thread must be in the working directory. */
export type CodexSessionTarget = {
  codexAppServer: CodexThreadReaderPort;
  directoriesMatch: CodexDirectoryMatcher;
  runtimeId: string;
  externalSessionId: string;
  workingDirectory: string;
};

export const readCodexThread = (
  codexAppServer: CodexThreadReaderPort,
  runtimeId: string,
  threadId: string,
): Effect.Effect<CodexAppServerThread, CodexAppServerError> =>
  Effect.gen(function* () {
    const response = yield* codexAppServer.request({
      runtimeId,
      method: "thread/read",
      params: { threadId, includeTurns: false },
    });
    // The transport already checked the result. This parse only narrows its type.
    const { thread } = parseCodexAppServerRequestResult("thread/read", response);
    if (thread.id !== threadId) {
      return yield* new HostValidationError({
        field: "threadId",
        message: "Codex returned a different thread. Select the matching session and retry.",
        details: { method: "thread/read", runtimeId, threadId, returnedThreadId: thread.id },
      });
    }
    return thread;
  });
