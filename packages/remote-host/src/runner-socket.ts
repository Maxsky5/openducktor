import { HOST_CHANNEL_MAX_CLIENT_MESSAGE_BYTES } from "@openducktor/contracts";
import type {
  LinkTransportEnd,
  LinkTransportReceiver,
  RunnerSocketAdmission,
} from "@openducktor/host";
import { Effect } from "effect";
import type { NodeServerSocket } from "./node-fetch-server";

export type RunnerSocketData = {
  kind: "runner";
  admission: RunnerSocketAdmission;
  socket?: ReturnType<typeof createSocketLink>;
};

/** One binary WebSocket message is one runner frame. The transport never sends a local error text. */
export const createSocketLink = (
  socket: Pick<NodeServerSocket<unknown>, "close" | "send" | "bufferedAmount">,
) => {
  let receiver: LinkTransportReceiver | undefined;
  let closed: { cause: unknown } | undefined;
  const waiting: Uint8Array[] = [];
  let bytes = 0;
  const disconnected = (cause: unknown) => {
    if (closed) return;
    closed = { cause };
    waiting.length = 0;
    receiver?.onClose(cause);
  };
  const transport: LinkTransportEnd = {
    open(listener) {
      receiver = listener;
      if (closed) return listener.onClose(closed.cause);
      for (const frame of waiting) listener.onFrame(frame);
      waiting.length = 0;
    },
    close(cause) {
      if (closed) return;
      disconnected(cause);
      socket.close(1000, "Runner link closed.");
    },
    isClosed: () => !!closed,
    bufferedAmount: () => socket.bufferedAmount(),
    send(frame) {
      if (closed) return false;
      if (socket.bufferedAmount() + frame.byteLength > HOST_CHANNEL_MAX_CLIENT_MESSAGE_BYTES) {
        transport.close(new Error("The runner link has too many unsent bytes."));
        return false;
      }
      if (socket.send(frame) !== 0) return true;
      // The socket can refuse writes before its close event reaches the registry.
      transport.close(new Error("The runner socket stopped accepting frames."));
      return false;
    },
  };
  return {
    transport,
    disconnected,
    message(data: string | Uint8Array) {
      if (closed) return;
      if (!(data instanceof Uint8Array))
        return transport.close(new Error("A runner frame must be binary."));
      if (receiver) return receiver.onFrame(data);
      bytes += data.byteLength;
      if (bytes > HOST_CHANNEL_MAX_CLIENT_MESSAGE_BYTES || waiting.length >= 32)
        return transport.close(new Error("Too many frames before runner admission."));
      waiting.push(data);
    },
    drain: () => receiver?.onDrain(),
  };
};

export const openRunnerSocket = (socket: NodeServerSocket<RunnerSocketData>) => {
  const link = createSocketLink(socket);
  socket.data.socket = link;
  socket.data.admission.open(link.transport);
};

export const checkRunnerSocket = (data: RunnerSocketData) => {
  Effect.runFork(
    data.admission
      .check()
      .pipe(Effect.catch((cause) => Effect.sync(() => data.socket?.transport.close(cause)))),
  );
};
