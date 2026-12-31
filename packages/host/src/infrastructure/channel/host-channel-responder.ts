import {
  encodeHostChannelBytesFrame,
  encodeHostChannelFrame,
  HOST_CHANNEL_RESULT_PART_BYTES,
  type HostChannelError,
  type HostChannelMessage,
  type HostCommandInputRecord,
  type RemoteFailure,
} from "@openducktor/contracts";
import type { JSONType } from "zod";
import type { HostChannelReply } from "../../ports/runner-link-channel-port";

/** Sends one event of a running request, before its reply. */
type EmitRequestEvent = (event: JSONType) => void;

/** The frame transport of one responder, such as a WebSocket or an in-memory link. */
export type HostChannelResponderTransport = {
  /** Sends one frame. Returns false when the transport could not take it. */
  send(frame: Uint8Array): boolean;
  /** The bytes that the transport has not sent yet. */
  bufferedAmount(): number;
  isClosed(): boolean;
  /** Ends the transport after a failed delivery. */
  fail(reason: string): void;
};

export type HostChannelResponderOptions<Result> = {
  /**
   * Runs a command. `signal` aborts when the requester cancels a cancellable command or the
   * transport closes during one. It never aborts another command. `emit` is the event sender
   * that `invoke` of the responder got for the request.
   */
  invoke(
    command: string,
    args: HostCommandInputRecord,
    signal: AbortSignal,
    emit: EmitRequestEvent | undefined,
    requestId: number,
  ): Promise<HostChannelReply<Result>>;
  /** True for a command that only reads, so a cancel can stop it at once. */
  isCancellable(command: string): boolean;
  /** Why the responder takes no new work now, or null. */
  refusal(): RemoteFailure | null;
  /** A short first part tells the client that a large reply can delay a channel probe. */
  announceLargeResults?: boolean;
  /** A larger reply fails with `reply_too_large`. */
  maxReplyBytes?: (command: string | undefined) => number | undefined;
  reportFailure(cause: unknown): void;
};

/**
 * The responder part of a host channel: it runs `invoke` requests, sends their results in parts
 * that wait for the transport to drain, and handles cancels. The client channel of the host and
 * the runner link both use it.
 */
export type HostChannelResponder<Result> = {
  /** Runs one request. `emit` sends the events of the request, when the requester reads them. */
  invoke(
    request: { id: number; command: string; args: HostCommandInputRecord },
    emit?: EmitRequestEvent,
  ): void;
  cancel(id: number): void;
  /** Sends the next result parts. Call it when the transport drains. */
  drain(): void;
  close(): void;
  sendResult(id: number, result: Result): void;
  sendError(id: number, error: HostChannelError): void;
  refuse(id: number, failure: RemoteFailure): void;
};

/** A result body that goes out in parts. `sent` counts the bytes in the parts sent so far. */
type PartedResult = { id: number; body: Uint8Array; sent: number };

/** A command that cannot stop at once keeps running after a cancel. */
const NEVER_CANCELLED = new AbortController().signal;
const encoder = new TextEncoder();

export const createHostChannelResponder = <Result>(
  transport: HostChannelResponderTransport,
  options: HostChannelResponderOptions<Result>,
): HostChannelResponder<Result> => {
  /** The running cancellable commands that a cancel or a close interrupts. */
  const reads = new Map<number, AbortController>();
  /** Large results in send order. A part goes out only while the transport buffers nothing. */
  let partedResults: PartedResult[] = [];

  const sendFrame = (frame: Uint8Array): void => {
    if (transport.isClosed()) return;
    if (!transport.send(frame)) transport.fail("Host channel could not send data.");
  };
  const send = (header: HostChannelMessage, body?: string): void =>
    sendFrame(encodeHostChannelFrame(header, body));
  const sendError = (id: number, error: HostChannelError): void =>
    send({ type: "error", id, error });

  /**
   * Sends the next parts of the large results. A part waits while the transport buffers data, so
   * on a slow link other messages pass between the parts. The drain sends the next part.
   */
  const sendResultParts = (): void => {
    while (!transport.isClosed() && transport.bufferedAmount() === 0) {
      const [next] = partedResults;
      if (!next) return;
      const size =
        options.announceLargeResults && next.sent === 0 ? 1 : HOST_CHANNEL_RESULT_PART_BYTES;
      const end = Math.min(next.sent + size, next.body.byteLength);
      const last = end === next.body.byteLength;
      const header: HostChannelMessage = { type: last ? "result" : "result_part", id: next.id };
      sendFrame(encodeHostChannelBytesFrame(header, next.body.subarray(next.sent, end)));
      next.sent = end;
      if (last) partedResults.shift();
    }
  };

  const sendResult = (id: number, result: Result, command?: string): void => {
    const body = encoder.encode(JSON.stringify(result ?? null));
    const limit = options.maxReplyBytes?.(command);
    if (limit !== undefined && body.byteLength > limit) {
      sendError(id, { kind: "reply_too_large", limitBytes: limit });
      return;
    }
    if (body.byteLength <= HOST_CHANNEL_RESULT_PART_BYTES) {
      sendFrame(encodeHostChannelBytesFrame({ type: "result", id }, body));
      return;
    }
    partedResults.push({ id, body, sent: 0 });
    sendResultParts();
  };

  const runInvoke = async (
    request: { id: number; command: string; args: HostCommandInputRecord },
    emit: EmitRequestEvent | undefined,
  ): Promise<void> => {
    const refused = options.refusal();
    if (refused) {
      sendError(request.id, { kind: "refused", failure: refused });
      return;
    }
    const cancel = options.isCancellable(request.command) ? new AbortController() : null;
    if (cancel) reads.set(request.id, cancel);
    try {
      const reply = await options.invoke(
        request.command,
        request.args,
        cancel?.signal ?? NEVER_CANCELLED,
        emit,
        request.id,
      );
      if (cancel?.signal.aborted) return;
      if ("error" in reply) sendError(request.id, reply.error);
      else sendResult(request.id, reply.result, request.command);
    } finally {
      if (cancel) reads.delete(request.id);
    }
  };

  return {
    invoke: (request, emit) => {
      runInvoke(request, emit).catch((cause: unknown) => {
        options.reportFailure(cause);
        transport.fail("Host command delivery failed.");
      });
    },
    cancel: (id) => {
      reads.get(id)?.abort(new Error("The client cancelled the request."));
      // The requester no longer reads this result, so its remaining parts stay unsent.
      const parted = partedResults.findIndex((result) => result.id === id);
      if (parted >= 0) partedResults.splice(parted, 1);
    },
    drain: sendResultParts,
    close: () => {
      for (const read of reads.values()) read.abort(new Error("The host channel closed."));
      reads.clear();
      partedResults = [];
    },
    sendResult,
    sendError,
    refuse: (id, failure) => sendError(id, { kind: "refused", failure }),
  };
};
