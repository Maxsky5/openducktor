import {
  decodeTerminalProtocolFrame,
  encodeTerminalProtocolFrame,
  isTerminalClientMessage,
  TERMINAL_PROTOCOL_MAX_HEADER_BYTES,
  TERMINAL_PROTOCOL_MAX_INPUT_BYTES,
  TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES,
  TERMINAL_PROTOCOL_VERSION,
  type TerminalFailure,
  type TerminalServerMessage,
} from "@openducktor/contracts";
import {
  type SerialGate,
  createSerialGate,
  createSerialLane,
  createTerminalClientSession,
  type SerialLane,
  type TerminalClientSession,
  type TerminalService,
} from "@openducktor/host";
import { Effect } from "effect";
import { type WebLogger, writeWebLogEffect } from "../logger";
import type { NodeServerSocket } from "../node-fetch-server";

const OUTBOUND_QUEUE_LIMIT = TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES * 2;
const MAX_CLIENT_FRAME_BYTES =
  4 + TERMINAL_PROTOCOL_MAX_HEADER_BYTES + TERMINAL_PROTOCOL_MAX_INPUT_BYTES;
/**
 * Frames of at least this size that hold only output from before an attach use per-message deflate
 * when the client negotiated it. All terminals of a client share one compression context, and other
 * people can add text to live output, such as a server log. The size of a compressed live frame
 * could then show if that text matches a secret in the context, so live output stays plain.
 */
const COMPRESS_MIN_BYTES = 1024;
const EMPTY_PAYLOAD: Uint8Array = new Uint8Array(0);

export type TerminalWebSocketService = Pick<
  TerminalService,
  | "runnerId"
  | "acknowledge"
  | "attach"
  | "detach"
  | "resize"
  | "write"
  | "observeActivity"
  | "observeList"
>;

type OutboundFrame = { bytes: Uint8Array; compress: boolean };

export type TerminalWebSocketData = {
  kind: "terminal";
  connectionId: string;
  remoteSignal?: AbortSignal;
  stopRemote?: () => void;
  terminalService: TerminalWebSocketService;
  clientSession: TerminalClientSession | null;
  backpressured: boolean;
  inFlightBytes: number;
  pendingBytes: number;
  pendingFrames: OutboundFrame[];
  drainWaiters: Set<(writable: boolean) => void>;
  attachPermit: SerialLane;
  /** Runs the messages of each terminal in arrival order. */
  messageGate: SerialGate;
  /** The terminal of the last attach, and the end of its output at that time. */
  attached: { terminalId: string; sequenceEnd: number } | null;
  closed: boolean;
  logger: WebLogger;
  onBackgroundFailure(cause: unknown): void;
};

export type TerminalServerSocket = NodeServerSocket<TerminalWebSocketData>;

export const createSocketData = (
  input: Pick<
    TerminalWebSocketData,
    "connectionId" | "terminalService" | "logger" | "onBackgroundFailure" | "remoteSignal"
  >,
): TerminalWebSocketData => {
  const data: TerminalWebSocketData = {
    kind: "terminal",
    connectionId: input.connectionId,
    terminalService: input.terminalService,
    clientSession: null,
    backpressured: false,
    inFlightBytes: 0,
    pendingBytes: 0,
    pendingFrames: [],
    drainWaiters: new Set(),
    attachPermit: createSerialLane(),
    messageGate: createSerialGate(),
    attached: null,
    closed: false,
    logger: input.logger,
    onBackgroundFailure: input.onBackgroundFailure,
  };
  if (input.remoteSignal !== undefined) data.remoteSignal = input.remoteSignal;
  return data;
};

/**
 * The terminal half of `hostWebSocketHandler`. That listener takes larger channel frames, so this
 * handler rejects a terminal frame above `MAX_CLIENT_FRAME_BYTES` itself.
 */
export const terminalWebSocketHandler = {
  message: runClientMessage,
  drain(socket: TerminalServerSocket) {
    const data = socket.data;
    if (data.closed) return;
    data.backpressured = false;
    data.inFlightBytes = 0;
    while (data.pendingFrames.length > 0 && !data.backpressured) {
      const frame = data.pendingFrames.shift();
      if (!frame) break;
      data.pendingBytes -= frame.bytes.byteLength;
      if (!sendFrame(socket, frame)) return;
    }
    if (!data.backpressured) {
      for (const finish of data.drainWaiters) finish(true);
    }
  },
  open(socket: TerminalServerSocket) {
    const signal = socket.data.remoteSignal;
    if (!signal) return;
    const close = () => beginClose(socket, 1001, "Remote connection ended.");
    signal.addEventListener("abort", close, { once: true });
    socket.data.stopRemote = () => signal.removeEventListener("abort", close);
    if (signal.aborted) close();
  },
  close(socket: TerminalServerSocket) {
    socket.data.stopRemote?.();
    const { clientSession, connectionId, logger, onBackgroundFailure, drainWaiters } = socket.data;
    socket.data.closed = true;
    for (const finish of drainWaiters) finish(false);
    socket.data.pendingFrames.length = 0;
    socket.data.pendingBytes = 0;
    socket.data.clientSession = null;
    if (!clientSession) return;
    void Effect.runPromise(clientSession.close()).catch((cause: unknown) => {
      void Effect.runPromise(
        writeWebLogEffect(
          logger,
          "error",
          `Failed to detach terminals from browser connection ${connectionId}: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      ).catch(onBackgroundFailure);
    });
  },
};

const beginClose = (socket: TerminalServerSocket, code: number, reason: string): void => {
  if (socket.data.closed) return;
  socket.data.closed = true;
  for (const finish of socket.data.drainWaiters) finish(false);
  socket.close(code, reason);
};

const closeForQueueOverflow = (socket: TerminalServerSocket): void => {
  beginClose(socket, 1013, "Terminal outbound queue limit exceeded.");
};

const sendFrame = (socket: TerminalServerSocket, frame: OutboundFrame): boolean => {
  const data = socket.data;
  if (data.closed) return false;
  const queuedBytes = data.inFlightBytes + data.pendingBytes;
  if (queuedBytes + frame.bytes.byteLength > OUTBOUND_QUEUE_LIMIT) {
    closeForQueueOverflow(socket);
    return false;
  }
  if (data.backpressured) {
    data.pendingFrames.push(frame);
    data.pendingBytes += frame.bytes.byteLength;
    return true;
  }
  const status = socket.send(frame.bytes, frame.compress);
  if (status === 0) {
    beginClose(socket, 1011, "Terminal connection could not send data.");
    return false;
  }
  if (status === -1) {
    data.backpressured = true;
    data.inFlightBytes = frame.bytes.byteLength;
  }
  return true;
};

/** True for a replay, and for a screen that holds no output from after the last attach. */
const isOutputFromBeforeAttach = (
  { attached }: TerminalWebSocketData,
  message: TerminalServerMessage,
): boolean =>
  message.type === "output"
    ? message.replay
    : message.type === "screen_restore" &&
      message.terminalId === attached?.terminalId &&
      message.sequenceEnd === attached.sequenceEnd;

const sendMessage = (
  socket: TerminalServerSocket,
  message: TerminalServerMessage,
  payload: Uint8Array = EMPTY_PAYLOAD,
): boolean => {
  const { data } = socket;
  if (message.type === "snapshot")
    data.attached = { terminalId: message.terminalId, sequenceEnd: message.snapshotSequenceEnd };
  const bytes = encodeTerminalProtocolFrame({ message, payload });
  const compress =
    bytes.byteLength >= COMPRESS_MIN_BYTES && isOutputFromBeforeAttach(data, message);
  return sendFrame(socket, { bytes, compress });
};

const waitForWritable = (socket: TerminalServerSocket): Effect.Effect<void> =>
  Effect.callback<void>((resume, signal) => {
    const data = socket.data;
    if (data.closed) {
      resume(Effect.interrupt);
      return;
    }
    if (!data.backpressured) {
      resume(Effect.void);
      return;
    }
    const finish = (writable: boolean): void => {
      data.drainWaiters.delete(finish);
      signal.removeEventListener("abort", canceled);
      resume(writable ? Effect.void : Effect.interrupt);
    };
    const canceled = (): void => {
      data.drainWaiters.delete(finish);
      signal.removeEventListener("abort", canceled);
    };
    data.drainWaiters.add(finish);
    signal.addEventListener("abort", canceled, { once: true });
  });

const sendProtocolError = (
  socket: TerminalServerSocket,
  failure: TerminalFailure,
  terminalId?: string,
): void => {
  const message: TerminalServerMessage = {
    version: TERMINAL_PROTOCOL_VERSION,
    type: "protocol_error",
    failure,
  };
  if (terminalId) {
    message.terminalId = terminalId;
  }
  sendMessage(socket, message);
};

const getClientSession = (socket: TerminalServerSocket): TerminalClientSession => {
  const existing = socket.data.clientSession;
  if (existing) return existing;
  const clientSession = createTerminalClientSession({
    clientId: `browser:${socket.data.connectionId}`,
    terminalService: socket.data.terminalService,
    send: (message, payload) => {
      if (!sendMessage(socket, message, payload))
        throw new Error("Terminal WebSocket could not queue an outbound frame.");
    },
  });
  socket.data.clientSession = clientSession;
  return clientSession;
};

function runClientMessage(socket: TerminalServerSocket, raw: string | Buffer): void {
  if (!Buffer.isBuffer(raw)) {
    sendProtocolError(socket, {
      code: "protocol_error",
      message: "Terminal WebSocket messages must be binary.",
    });
    beginClose(socket, 1003, "Binary terminal frames required.");
    return;
  }
  if (raw.byteLength > MAX_CLIENT_FRAME_BYTES) {
    sendProtocolError(socket, {
      code: "message_too_large",
      message: "Terminal client frame exceeds the 128 KiB input and header limit.",
    });
    beginClose(socket, 1009, "Terminal client frame is too large.");
    return;
  }
  let decoded: ReturnType<typeof decodeTerminalProtocolFrame>;
  try {
    decoded = decodeTerminalProtocolFrame(
      new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
    );
  } catch (cause) {
    sendProtocolError(socket, {
      code: "protocol_error",
      message: cause instanceof Error ? cause.message : String(cause),
    });
    beginClose(socket, 1002, "Invalid terminal frame.");
    return;
  }
  if (!isTerminalClientMessage(decoded.message)) {
    sendProtocolError(socket, {
      code: "protocol_error",
      message: "Browser terminal traffic must use a client message type.",
    });
    beginClose(socket, 1002, "Invalid terminal message direction.");
    return;
  }
  const message = decoded.message;
  const handle = Effect.suspend(() =>
    socket.data.closed ? Effect.void : getClientSession(socket).handle(message, decoded.payload),
  );
  const operation =
    message.type === "attach"
      ? socket.data.attachPermit.run(waitForWritable(socket).pipe(Effect.flatMap(() => handle)))
      : handle;
  Effect.runFork(
    socket.data.messageGate.run("terminalId" in message ? message.terminalId : "", operation),
  );
}
