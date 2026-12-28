import {
  encodeHostChannelFrame,
  remoteFailure,
  splitHostChannelFrame,
  type RemoteFailure,
} from "@openducktor/contracts";
import {
  SOLO_USER_ID,
  type RunnerStreamHeader,
  runnerChannelFrameTypeSchema,
  runnerChannelInputSchema,
  runnerChannelMessageSchema,
  type RunnerChannelRequest,
  type RunnerChannelRequestMessage,
} from "@openducktor/contracts/runner-link";
import { readWire } from "@openducktor/contracts/wire-reader";
import { createChannelRequester, parseChannelJson } from "@openducktor/contracts/channel";
import { z, type JSONType } from "zod";
import type { HostChannelReply, RunnerLinkRequester } from "../../ports/runner-link-channel-port";
import {
  createHostChannelResponder,
  type HostChannelResponderOptions,
} from "../channel/host-channel-responder";
import type { LinkTransportEnd } from "../../ports/link-transport-port";

/** A request of the other end that is not an `invoke`. */
type RunnerLinkControlRequest = Exclude<RunnerChannelRequestMessage, { method: "invoke" }>;

export type RunnerLinkEndOptions = {
  transport: LinkTransportEnd;
  responder: Pick<HostChannelResponderOptions<unknown>, "invoke" | "isCancellable">;
  /** Why this end takes no `invoke` request now, or null. */
  refusal(): RemoteFailure | null;
  /** Answers a control request, such as `runner.hello`. */
  control(request: RunnerLinkControlRequest): HostChannelReply;
  /** The JSON body of a host event of the runner. */
  onHostEvent?(body: Uint8Array): void;
  /** The start or the end of a batch of host events of the runner. */
  onHostEventBatch?(boundary: "start" | "end"): void;
  /** A session fact of the runner journal, with its JSON body. */
  onJournalFrame?(frame: { cursor: number; body: Uint8Array }): void;
  onJournalAck?(cursor: number): void;
  /** Why the runner stopped the replay of its journal. */
  onJournalFault?(message: string): void;
  onStream?(header: RunnerStreamHeader, body: Uint8Array | null): void;
  onDrain?(): void;
  onClose?(cause: unknown): void;
  reportFailure(cause: unknown): void;
};

export type RunnerLinkEnd = RunnerLinkRequester & {
  /** Sends a frame without a request, such as a host event or a journal frame. */
  sendFrame(frame: Uint8Array): void;
  close(cause: unknown): void;
};

/** The ID of a request of any kind, also of a kind that this end does not know. */
const requestIdSchema = z.object({
  type: z.literal("request"),
  id: z.number().int().nonnegative(),
});

/** The ID of a reply of any form, also of a form that this end does not know. */
const replyIdSchema = z.object({
  type: z.enum(["result", "result_part", "error"]),
  id: z.number().int().nonnegative(),
});

const UPDATE_BOTH = "Update the server and the runner to the same OpenDucktor version.";

/**
 * One end of a runner link. It joins a requester for its own requests and a responder for the
 * requests of the other end. Each end keeps its own request ID space, so the requests of both ends
 * never mix. It reads the requests and the data of the other end with `readWire`, so an
 * additive change of the other end keeps the protocol version. The transport keeps the frame
 * order, so the events of a request arrive before its answer.
 */
export const createRunnerLinkEnd = (options: RunnerLinkEndOptions): RunnerLinkEnd => {
  const { transport } = options;
  let closed = false;
  const closeLink = (cause: unknown): void => {
    if (closed) return;
    closed = true;
    transport.close(cause);
  };
  const sendFrame = (frame: Uint8Array): void => {
    if (closed) return;
    if (!transport.send(frame)) closeLink(new Error("The runner link could not send data."));
  };
  const requester = createChannelRequester<RunnerChannelRequest>({
    send: (frame) => {
      if (!transport.send(frame)) throw new Error("The runner link is closed.");
    },
  });
  const responder = createHostChannelResponder<unknown>(
    {
      send: (frame) => transport.send(frame),
      bufferedAmount: () => transport.bufferedAmount(),
      isClosed: () => closed || transport.isClosed(),
      fail: (reason) => closeLink(new Error(reason)),
    },
    {
      invoke: options.responder.invoke,
      isCancellable: options.responder.isCancellable,
      refusal: options.refusal,
      reportFailure: options.reportFailure,
    },
  );

  const readInput = (raw: JSONType): void => {
    // A newer end can add fields to a request, so this end drops the fields that it does not know.
    const read = readWire(runnerChannelInputSchema, raw);
    if (read.status !== "read") {
      const id = readWire(requestIdSchema, raw);
      if (id.status !== "read")
        throw new Error("The runner link sent an invalid request.", {
          cause: read.status === "invalid" ? read.error : undefined,
        });
      responder.refuse(
        id.data.id,
        read.status === "newer"
          ? // A newer end can send a request of a kind that this end does not know.
            remoteFailure(
              "function_unavailable",
              "This end of the runner link does not know the request.",
              UPDATE_BOTH,
            )
          : remoteFailure(
              "invalid_protocol",
              `The runner link sent an invalid request: ${read.error.message}`,
              UPDATE_BOTH,
            ),
      );
      return;
    }
    const message = read.data;
    if (message.type === "cancel") {
      responder.cancel(message.id);
      return;
    }
    if (message.userId !== undefined && message.userId !== SOLO_USER_ID)
      throw new Error("The runner link received an invalid solo user.");
    if (message.method === "invoke") {
      const { id } = message;
      responder.invoke(
        message,
        message.events
          ? (event) =>
              sendFrame(
                encodeHostChannelFrame({ type: "operation_event", id }, JSON.stringify(event)),
              )
          : undefined,
      );
      return;
    }
    const reply = options.control(message);
    if ("error" in reply) responder.sendError(message.id, reply.error);
    else responder.sendResult(message.id, reply.result);
  };

  const receive = (frame: Uint8Array): void => {
    const { header, body } = splitHostChannelFrame(frame);
    const raw = parseChannelJson(header, "header");
    const frameType = readWire(runnerChannelFrameTypeSchema, raw);
    if (frameType.status !== "read")
      throw new Error("The runner link sent a frame without a type.");
    if (frameType.data.type === "request" || frameType.data.type === "cancel") {
      readInput(raw);
      return;
    }
    const message = readWire(runnerChannelMessageSchema, raw);
    if (message.status === "newer") {
      // A newer end can send a frame that this end does not know. A reply that this end cannot
      // read fails its request, because the request gets no other answer. This end skips another
      // frame.
      const reply = readWire(replyIdSchema, raw);
      if (reply.status === "read")
        requester.reject(
          reply.data.id,
          new Error(
            `The runner link sent a reply that this OpenDucktor version cannot read. ${UPDATE_BOTH}`,
          ),
        );
      return;
    }
    if (message.status === "invalid")
      throw new Error("The runner link sent an invalid frame.", { cause: message.error });
    const data = message.data;
    switch (data.type) {
      case "result":
      case "result_part":
      case "error":
        requester.receiveReply(data, body);
        return;
      case "operation_event":
        requester.receiveEvent(data.id, body);
        return;
      case "host_event":
        if (body === null) throw new Error("The runner link sent a host event without a body.");
        options.onHostEvent?.(body);
        return;
      case "host_event_batch":
        options.onHostEventBatch?.(data.boundary);
        return;
      case "open":
      case "credit":
      case "data":
      case "end":
      case "reset":
        if (!options.onStream) throw new Error("This link did not negotiate streams.");
        options.onStream(data, body);
        return;
      case "journal_ack":
        if (!options.onJournalAck || body !== null)
          throw new Error("Unexpected runner journal acknowledgement.");
        options.onJournalAck(data.cursor);
        return;
      case "journal_frame":
        if (body === null) throw new Error("The runner link sent a journal frame without a body.");
        options.onJournalFrame?.({ cursor: data.cursor, body });
        return;
      case "journal_fault":
        options.onJournalFault?.(data.message);
    }
  };

  transport.open({
    onFrame: (frame) => {
      if (closed) return;
      try {
        receive(frame);
      } catch (cause) {
        options.reportFailure(cause);
        closeLink(cause);
      }
    },
    onDrain: () => {
      responder.drain();
      options.onDrain?.();
    },
    onClose: (cause) => {
      closed = true;
      responder.close();
      requester.close(cause);
      options.onClose?.(cause);
    },
  });

  return {
    request: requester.request,
    sendFrame,
    close: closeLink,
  };
};
