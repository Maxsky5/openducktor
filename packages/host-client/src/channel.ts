import {
  HOST_CHANNEL_SILENCE_LIMIT_MS,
  hostChannelMessageSchema,
  hostChannelMessageOwnerSchema,
  hostEventsOpenedSchema,
  splitHostChannelFrame,
  taskEventLeaseSchema,
  type HostChannelRequest,
  type HostEventCursor,
  type HostEventsOpened,
  type NotificationCursor,
  type NotificationStreamFrame,
  type RemoteAccessState,
  type TaskEventLease,
  type TaskEventStreamFrame,
  type TaskEventStreamSubscribe,
} from "@openducktor/contracts";
import type { JSONType } from "zod";
import {
  createChannelRequester,
  decodeChannelBody,
  HostChannelProtocolError,
  HostChannelRequestError,
  parseChannelJson,
} from "@openducktor/contracts/channel";
import { HostUnreachableError } from "./host-unreachable-error";
import { HostInvokeError } from "./invoke-utils";
import { RemoteRefusalError, type RemoteSocketConnection } from "./remote/transport";
import { readExact, readWire } from "@openducktor/contracts/wire-reader";

export { HostChannelProtocolError, HostChannelRequestError } from "@openducktor/contracts/channel";

/** The host answered a request with an error of a kind that this client does not know. */
export class HostChannelNewerReplyError extends Error {
  constructor() {
    super("The host sent an error that this app cannot read.");
    this.name = "HostChannelNewerReplyError";
  }
}

class HostInvocationEpochError extends Error {
  constructor() {
    super("The host changed before this request could start. Review the saved session and retry.");
  }
}

export const requireHostInvocationEpoch = (
  expected: string | undefined,
  actual: string | undefined,
): void => {
  if (expected !== undefined && actual !== expected) throw new HostInvocationEpochError();
};

/** Recognizes refusals that prove an invocation did not run. */
export const isHostInvocationRefused = (cause: unknown): cause is Error =>
  cause instanceof HostInvocationEpochError ||
  cause instanceof RemoteRefusalError ||
  (cause instanceof HostInvokeError &&
    cause.cause instanceof HostChannelRequestError &&
    cause.cause.error.kind === "refused");

/**
 * The error of a failed request. A host failure keeps its structured failure, and a protocol error
 * stays as it is. Any other cause is a channel that did not carry the request to the host.
 */
export const hostChannelInvokeError = (cause: unknown): Error => {
  if (cause instanceof HostChannelRequestError)
    return new HostInvokeError(
      cause.message,
      cause.error.kind === "host" ? (cause.error.response.failure ?? null) : null,
      cause,
      cause.error.kind === "host" ? cause.error.response.operationProgress : undefined,
      cause.error.kind === "host" ? (cause.error.response.details ?? null) : null,
    );
  // A mismatch with the host and a changed host are not a lost connection.
  return cause instanceof HostChannelProtocolError || cause instanceof HostInvocationEpochError
    ? cause
    : new HostUnreachableError(cause);
};

/** One host event. Its envelope JSON decodes only when a reader asks for it. */
export type HostChannelEvent = {
  id: number;
  name: string;
  body(): string;
};

export type HostChannelHandlers = {
  hostEvent(event: HostChannelEvent): void;
  notification(frame: NotificationStreamFrame): void;
  remoteAccessState?(state: RemoteAccessState): void;
  /**
   * Runs after the client skips a message or list items that it does not know, from a host of a
   * newer build. Null fails the channel on such data instead, for a host of the same build.
   */
  newerHostData: (() => void) | null;
};

export type HostChannelSessionOptions = {
  send(frame: Uint8Array): void;
  onRequest?:
    | ((request: HostChannelRequest, bytes: number) => (() => void) | undefined)
    | undefined;
  handlers: HostChannelHandlers;
  /** Reports a handler failure. Handler failures do not end the channel. */
  onHandlerError(cause: unknown): void;
};

/** The protocol state of one open host channel socket. */
export type HostChannelSession = {
  hasPartialResult(): boolean;
  /**
   * Sends one request and resolves with its result. Rejects with `HostChannelRequestError` when the
   * host answers without a result, with the close cause when the channel ends first, and with the
   * signal reason on abort. An abort drops the request at once; the host may still run it.
   */
  request(request: HostChannelRequest, signal?: AbortSignal): Promise<JSONType>;
  /**
   * Creates a task lease and delivers its frames to `onFrame`. The session registers the lease
   * before the next frame, so no frame of it is lost.
   */
  subscribeTaskEvents(
    input: TaskEventStreamSubscribe,
    onFrame: (frame: TaskEventStreamFrame) => void,
  ): Promise<TaskEventLease>;
  /** Delivers the frames of an existing lease on this socket. The host replays unacknowledged frames. */
  attachTaskEvents(
    subscriptionId: string,
    onFrame: (frame: TaskEventStreamFrame) => void,
  ): Promise<void>;
  /** Stops local delivery at once and releases the lease on the host. */
  releaseTaskEvents(subscriptionId: string): Promise<void>;
  /** Reads one host frame. Throws `HostChannelProtocolError` for a frame that it cannot read. */
  receive(frame: Uint8Array): void;
  /** Rejects all pending requests with `cause`. Later requests reject with it too. */
  close(cause: unknown): void;
};

export const createHostChannelSession = ({
  send,
  onRequest,
  handlers,
  onHandlerError,
}: HostChannelSessionOptions): HostChannelSession => {
  const requester = createChannelRequester<HostChannelRequest>({ send, onRequest });
  const taskHandlers = new Map<string, (frame: TaskEventStreamFrame) => void>();

  // A host of the same build gets the exact contract schemas, so data that it does not know fails.
  const readHostData = handlers.newerHostData === null ? readExact : readWire;

  const run = (handler: () => void): void => {
    try {
      handler();
    } catch (cause) {
      onHandlerError(cause);
    }
  };

  /** Skips a message of a newer host. Its request fails, and its task subscription takes a new snapshot. */
  const skipNewerMessage = (raw: JSONType): void => {
    // The owner fields can also have fields that this client does not know.
    const header = readWire(hostChannelMessageOwnerSchema, raw);
    if (header.status !== "read") return;
    const message = header.data;
    if (message.type === "error") {
      requester.reject(message.id, new HostChannelNewerReplyError());
      return;
    }
    // The task stream applies changes in order, so a skipped change needs a new snapshot.
    const onFrame = taskHandlers.get(message.subscriptionId);
    if (onFrame)
      run(() =>
        onFrame({ type: "snapshot_required", cursor: message.frame.cursor, reason: "buffer_gap" }),
      );
  };

  return {
    hasPartialResult: requester.hasPartialResult,
    // The host interrupts a cancelled read and sends no answer.
    request: (request, signal) => requester.request(request, { signal }),
    subscribeTaskEvents: async (input, onFrame) => {
      let lease: TaskEventLease | null = null;
      await requester.request(
        { method: "task_events.subscribe", input },
        {
          onResult: (value) => {
            const parsed = readHostData(taskEventLeaseSchema, value);
            if (parsed.status !== "read")
              throw new HostChannelProtocolError("The host sent an invalid task lease.");
            lease = parsed.data;
            taskHandlers.set(lease.subscriptionId, onFrame);
          },
        },
      );
      if (!lease) throw new HostChannelProtocolError("The host sent no task lease.");
      return lease;
    },
    attachTaskEvents: async (subscriptionId, onFrame) => {
      await requester.request(
        { method: "task_events.attach", subscriptionId },
        { onResult: () => taskHandlers.set(subscriptionId, onFrame) },
      );
    },
    releaseTaskEvents: async (subscriptionId) => {
      taskHandlers.delete(subscriptionId);
      await requester.request({ method: "task_events.release", subscriptionId });
    },
    receive(frame) {
      let header: string;
      let body: Uint8Array | null;
      try {
        ({ header, body } = splitHostChannelFrame(frame));
      } catch (cause) {
        throw new HostChannelProtocolError("The host channel sent invalid UTF-8.", { cause });
      }
      const raw = parseChannelJson(header, "message header");
      const parsed = readHostData(hostChannelMessageSchema, raw);
      if (parsed.status === "invalid")
        throw new HostChannelProtocolError("The host channel sent an invalid message.", {
          cause: parsed.error,
        });
      if (parsed.status === "newer" || parsed.dropped) run(() => handlers.newerHostData?.());
      // A newer host can send a message that this client does not know. The client skips it.
      if (parsed.status === "newer") {
        skipNewerMessage(raw);
        return;
      }
      const message = parsed.data;
      switch (message.type) {
        case "result":
        case "result_part":
        case "error":
          requester.receiveReply(message, body);
          return;
        case "host_event": {
          if (body === null)
            throw new HostChannelProtocolError("The host channel sent an event without a body.");
          const bytes = body;
          const event: HostChannelEvent = {
            id: message.id,
            name: message.name,
            body: () => decodeChannelBody(bytes),
          };
          run(() => handlers.hostEvent(event));
          return;
        }
        case "notification":
          run(() => handlers.notification(message.frame));
          return;
        case "task_frame": {
          const onFrame = taskHandlers.get(message.subscriptionId);
          if (onFrame) run(() => onFrame(message.frame));
          return;
        }
        case "remote_access_state": {
          const onState = handlers.remoteAccessState;
          if (onState) run(() => onState(message.state));
          return;
        }
        case "heartbeat":
          return;
      }
    },
    close(cause) {
      taskHandlers.clear();
      requester.close(cause);
    },
  };
};

/** Why an open host channel can no longer serve its client. */
export type HostChannelLoss =
  | { reason: "closed"; cause: unknown }
  | { reason: "silent" }
  | { reason: "unreadable"; cause: unknown }
  | { reason: "send_failed"; cause: unknown };

/**
 * Where a client stands in the host event and notification replay. One object lives across the
 * channels of a client: each channel advances it, and the next channel replays from it.
 */
export type HostChannelCursors = {
  hostEvents: HostEventCursor | null;
  notifications: NotificationCursor | null;
};

/** What the replay of a new channel says about the events that the client missed. */
export type HostChannelReplay = Pick<HostEventsOpened, "hostChanged" | "gaps">;

export type OpenHostChannelOptions = {
  /** Opens the socket. It must close when `signal` aborts. */
  open(
    onFrame: (frame: Uint8Array) => void,
    onClose: (cause?: unknown) => void,
    events?: Uint8Array,
  ): Promise<RemoteSocketConnection>;
  /** Carry events.open on the socket upgrade when the host agreed to process it there. */
  openWithEvents?: boolean;
  /** The lifetime of this channel. Its abort closes the session. */
  signal: AbortSignal;
  cursors: HostChannelCursors;
  handlers: HostChannelHandlers;
  onHandlerError(cause: unknown): void;
  /** Runs once a received frame arrives, before the session reads it. */
  onFrame?(): void;
  onRequest?: HostChannelSessionOptions["onRequest"];
  /** Runs for each loss. The owner ends the channel and decides how to reconnect. */
  onLost(loss: HostChannelLoss): void;
  schedule?(callback: () => void, delayMs: number): () => void;
};

export type OpenedHostChannel = {
  session: HostChannelSession;
  replay: HostChannelReplay;
  hostEpoch: string;
};

const scheduleTimeout = (callback: () => void, delayMs: number): (() => void) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

/**
 * Opens a socket and the protocol session on it, and opens host events from `cursors`. The host
 * replays the retained events and notifications after the cursors before this resolves, and later
 * frames advance the cursors. It watches for silence, because a network path can drop an idle
 * socket without closing it and the host sends heartbeats. It reports each loss of the channel to
 * `onLost`. A host refusal rejects with `HostChannelRequestError`, and an invalid replay result
 * with `HostChannelProtocolError`.
 */
export const openHostChannel = async ({
  open,
  openWithEvents,
  signal,
  cursors,
  handlers,
  onHandlerError,
  onFrame,
  onRequest,
  onLost,
  schedule = scheduleTimeout,
}: OpenHostChannelOptions): Promise<OpenedHostChannel> => {
  let socket: RemoteSocketConnection | null = null;
  let cancelSilence: (() => void) | null = null;
  const watchSilence = () => {
    cancelSilence?.();
    cancelSilence = schedule(() => onLost({ reason: "silent" }), HOST_CHANNEL_SILENCE_LIMIT_MS);
  };
  const initial = openWithEvents ? Promise.withResolvers<Uint8Array>() : null;
  const session = createHostChannelSession({
    onRequest,
    send: (frame) => {
      if (!socket && initial) return initial.resolve(frame);
      if (!socket) throw new Error("The host channel is not open.");
      void socket.send(frame).catch((cause: unknown) => onLost({ reason: "send_failed", cause }));
    },
    handlers: {
      ...handlers,
      hostEvent: (event) => {
        // A replay runs only for a cursor of this host process, so the cursor follows it.
        if (cursors.hostEvents) cursors.hostEvents.hostEventId = event.id;
        handlers.hostEvent(event);
      },
      notification: (frame) => {
        cursors.notifications = frame.cursor;
        handlers.notification(frame);
      },
    },
    onHandlerError,
  });
  signal.addEventListener(
    "abort",
    () => {
      cancelSilence?.();
      session.close(signal.reason);
    },
    { once: true },
  );
  const connect = async (events?: Uint8Array) => {
    socket = await open(
      (frame) => {
        if (signal.aborted) return;
        onFrame?.();
        watchSilence();
        try {
          session.receive(frame);
        } catch (cause) {
          onLost({ reason: "unreadable", cause });
        }
      },
      (cause) => onLost({ reason: "closed", cause }),
      events,
    );
    signal.throwIfAborted();
    watchSilence();
  };
  if (!initial) await connect();
  // Register the request before the upgrade. The first reply can arrive in the same packet.
  const replay = session.request(
    {
      method: "events.open",
      cursor: cursors.hostEvents,
      notificationCursor: cursors.notifications,
    },
    signal,
  );
  const reply = initial
    ? (await Promise.all([replay, initial.promise.then(connect)]))[0]
    : await replay;
  const opened = (handlers.newerHostData === null ? readExact : readWire)(
    hostEventsOpenedSchema,
    reply,
  );
  if (opened.status !== "read")
    throw new HostChannelProtocolError(
      "The host sent an invalid events.open result.",
      opened.status === "invalid" ? { cause: opened.error } : undefined,
    );
  signal.throwIfAborted();
  cursors.hostEvents = { hostEpoch: opened.data.hostEpoch, hostEventId: opened.data.hostEventId };
  return {
    session,
    hostEpoch: opened.data.hostEpoch,
    replay: { hostChanged: opened.data.hostChanged, gaps: opened.data.gaps },
  };
};
