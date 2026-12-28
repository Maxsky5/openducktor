import type {
  CodexJsonRpcRequest,
  CodexJsonRpcTransport,
} from "@openducktor/adapters-codex-app-server";
import { errorMessage } from "../../effect/host-errors";
import type { CodexAppServerRequestResult } from "@openducktor/contracts";
import type { CodexAppServerStreamEvent } from "../../ports/codex-app-server-port";
import { mapCodexTurnCompletedError } from "../codex/codex-app-server-transport-messages";
import { formatCodexAuthErrorMessage, isCodexUnauthorizedCause } from "../codex/codex-auth-error";

export const wrapCodexAuthTransport = (
  transport: CodexJsonRpcTransport,
  profileLabel: string,
  loginFolder: string | null,
) => ({
  ...transport,
  request: async (
    input: CodexJsonRpcRequest,
    onResponse?: () => void,
  ): Promise<CodexAppServerRequestResult> => {
    try {
      const result = await transport.request(input, onResponse);
      if (
        input.method === "turn/start" &&
        "turn" in result &&
        result.turn.error &&
        isCodexUnauthorizedCause(result.turn.error)
      ) {
        return {
          ...result,
          turn: {
            ...result.turn,
            error: {
              ...result.turn.error,
              message: formatCodexAuthErrorMessage(
                profileLabel,
                loginFolder,
                result.turn.error.message,
              ),
            },
          },
        };
      }
      return result;
    } catch (cause) {
      if (isCodexUnauthorizedCause(cause)) {
        throw new Error(
          formatCodexAuthErrorMessage(profileLabel, loginFolder, errorMessage(cause)),
          { cause },
        );
      }
      throw cause;
    }
  },
});

export const rewriteCodexAuthRuntimeEvent = (
  event: CodexAppServerStreamEvent,
  profileLabel: string,
  loginFolder: string | null,
): CodexAppServerStreamEvent => {
  if (event.kind !== "notification") return event;
  const nextMessage = mapCodexTurnCompletedError(event.message, (error, status, message) =>
    status === "failed" && isCodexUnauthorizedCause(error)
      ? {
          ...error,
          message: formatCodexAuthErrorMessage(profileLabel, loginFolder, message),
        }
      : null,
  );
  return nextMessage === event.message ? event : { ...event, message: nextMessage };
};
