import type { Writable } from "node:stream";
import type {
  CodexAppServerClientNotification,
  CodexAppServerClientRequest,
  CodexAppServerRequestId,
  CodexAppServerRespondError,
  CodexAppServerRespondResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostOperationErrorAggregate, toHostOperationError } from "../../effect/host-errors";

const WRITE_OPERATION = "codexAppServerTransport.writeLine";

export type CodexTransportResponseMessage = {
  jsonrpc: "2.0";
  id: CodexAppServerRequestId;
  result?: CodexAppServerRespondResult;
  error?: CodexAppServerRespondError;
};

type CodexTransportNotifyMessage = {
  jsonrpc: "2.0";
} & CodexAppServerClientNotification;

export type CodexTransportMessage =
  | CodexTransportResponseMessage
  | CodexTransportNotifyMessage
  | (CodexAppServerClientRequest & { jsonrpc: "2.0"; id: number });

export const writeJsonLine = (
  stdin: Writable,
  payload: CodexTransportMessage,
  onIssued?: () => void,
): Effect.Effect<void, HostOperationErrorAggregate> =>
  Effect.callback((resume) => {
    const line = `${JSON.stringify(payload)}\n`;
    onIssued?.();
    stdin.write(line, (error) => {
      if (error) {
        resume(Effect.fail(toHostOperationError(error, WRITE_OPERATION)));
        return;
      }
      resume(Effect.void);
    });
  });
