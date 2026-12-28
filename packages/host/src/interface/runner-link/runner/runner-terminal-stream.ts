import {
  isTerminalClientMessage,
  TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createTerminalClientSession } from "../../../application/terminals/terminal-client-session";
import type { TerminalService } from "../../../application/terminals/terminal-service";
import type { RunnerStream } from "../../../ports/runner-stream-port";
import { readTerminalFrames, encodeTerminalStreamFrame } from "../terminal-frames";

export const serveTerminalStream = async (
  terminals: TerminalService,
  stream: RunnerStream,
  signal: AbortSignal,
) => {
  let queued = 0;
  let sending = Promise.resolve();
  const client = createTerminalClientSession({
    clientId: crypto.randomUUID(),
    terminalService: terminals,
    send: (message, payload) => {
      const frame = encodeTerminalStreamFrame({ message, payload });
      queued += frame.length;
      if (queued > 2 * TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES) {
        stream.reset("The client stopped consuming terminal output.");
        return;
      }
      sending = sending
        .then(() => stream.write(frame))
        .then(
          () => {
            queued -= frame.length;
          },
          () => {
            stream.reset("The terminal output stream closed.");
          },
        );
    },
  });
  try {
    for await (const { message, payload } of readTerminalFrames(stream)) {
      if (
        !isTerminalClientMessage(message) ||
        ("runnerId" in message && message.runnerId !== terminals.runnerId)
      )
        throw new Error("Invalid terminal request or runner.");
      await Effect.runPromise(client.handle(message, payload), { signal });
    }
  } finally {
    await Effect.runPromise(client.close());
    await sending;
  }
};
