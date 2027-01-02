import { isNoProjectNotification } from "./no-project-projection";
import type { MediaPreviews } from "./media-preview";
import {
  type HostCommandInputRecord,
  encodeHostChannelFrame,
  hostChannelClientMessageSchema,
  isHostReadCommand,
  remoteFailure,
  HOST_CHANNEL_HEARTBEAT_INTERVAL_MS,
  type HostChannelClientMessage,
  type HostChannelMessage,
  type HostChannelRequestMessage,
  type CompactTaskList,
  type HostEventsOpened,
  type RemoteAccessState,
  type RemoteFailure,
  type TaskEventLease as TaskEventLeaseResult,
  parseJsonWith,
} from "@openducktor/contracts";
import {
  createHostChannelResponder,
  type EffectNodeHostCommandRouter,
  type HostChannelReply as HostChannelReplyOf,
  type HostChannelResponder,
  type HostChannelResponderOptions,
  type HostCommandResult,
} from "@openducktor/host";
import { Effect, Fiber, Stream } from "effect";
import { errorMessage } from "./effect/web-errors";
import type { BufferedHostEventStream } from "./host-event-bus";
import type { NodeServerSocket } from "./node-fetch-server";
import type {
  TaskEventFrameSink,
  TaskEventLease,
  TaskEventLeaseManager,
} from "./task-event-leases";

/** A value that the host sends as the body of a result frame. */
type HostChannelResult =
  | HostCommandResult
  | CompactTaskList
  | HostEventsOpened
  | TaskEventLeaseResult
  | null;
/** The reply of a command: its result, or why it has none. */
export type HostChannelReply = HostChannelReplyOf<HostCommandResult | CompactTaskList>;

/**
 * Frames of at least this size use per-message deflate when the client negotiated it. The frame of
 * a streamed token is about 500 to 800 bytes. It repeats the IDs and paths of the frame before it,
 * so deflate removes most of it. A smaller frame, such as a heartbeat, saves less than the packet
 * header that carries it.
 */
const COMPRESS_MIN_BYTES = 256;
/** Task frames wait while the socket buffers this many bytes, and resume on drain. */
const TASK_FRAME_BUFFER_BYTES = 1024 * 1024;
/** A client that lets this many bytes of events queue up cannot keep up, so its channel closes. */
const EVENT_BUFFER_LIMIT_BYTES = 64 * 1024 * 1024;
type EventsOpenRequest = Extract<HostChannelRequestMessage, { method: "events.open" }>;

export type HostChannelOptions = {
  media?: { previews: MediaPreviews; origin: string };
  initialEvents?: EventsOpenRequest | null;
  hostEvents: BufferedHostEventStream;
  notifications: EffectNodeHostCommandRouter["notificationStream"];
  /** True for a remote client that does not show No project, so its events stay out. */
  hidesNoProject?: boolean;
  /** Task leases of this admission or local operator. */
  leases: TaskEventLeaseManager;
  maxLeases?: number;
  /** Remote clients negotiate probes. Local channels use the same build and always support them. */
  probeEnabled?: boolean;
  /**
   * Runs a command under the policy of this listener. `signal` aborts when the client cancels a
   * host read or the socket closes during one. It never aborts for a command that can change state.
   */
  invoke(
    command: string,
    args: HostCommandInputRecord,
    signal: AbortSignal,
  ): Promise<HostChannelReply>;
  /** The live remote access state, for the local operator only. */
  remoteAccessStates?: Stream.Stream<RemoteAccessState>;
  /** A larger command reply fails with `reply_too_large`. */
  maxReplyBytes?: number;
  /**
   * Why the host takes no new work now, or null. A refusing host also ends notifications on
   * purpose, so their end is no failure then.
   */
  refusal(): RemoteFailure | null;
  /** Aborts when the admission of this client ends. */
  signal?: AbortSignal;
  reportFailure(cause: unknown): void;
};

export type HostChannelSocketData = {
  kind: "channel";
  options: HostChannelOptions;
  closed: boolean;
  eventsOpened: boolean;
  /** The generation of each task lease that this socket receives. */
  leases: Map<string, number>;
  stops: Set<() => void>;
  remoteAccess: (() => void) | null;
  /** Answers the requests of this socket. `open` creates it, before the first message. */
  responder: HostChannelResponder<HostChannelResult> | null;
};

export type HostChannelSocket = NodeServerSocket<HostChannelSocketData>;

export const createHostChannelSocketData = (
  options: HostChannelOptions,
): HostChannelSocketData => ({
  kind: "channel",
  options,
  closed: false,
  eventsOpened: false,
  leases: new Map(),
  stops: new Set(),
  remoteAccess: null,
  responder: null,
});

const HEARTBEAT_FRAME = encodeHostChannelFrame({ type: "heartbeat" });

const closeChannel = (socket: HostChannelSocket, code: number, reason: string): void => {
  if (socket.data.closed) return;
  socket.data.closed = true;
  socket.close(code, reason);
};

/** Sends one frame. Returns false when the socket cannot take it. */
const sendOnSocket = (socket: HostChannelSocket, frame: Uint8Array): boolean =>
  socket.send(frame, frame.byteLength >= COMPRESS_MIN_BYTES) !== 0;

const sendFrame = (socket: HostChannelSocket, frame: Uint8Array): void => {
  if (socket.data.closed) return;
  if (!sendOnSocket(socket, frame)) closeChannel(socket, 1011, "Host channel could not send data.");
};

const send = (socket: HostChannelSocket, header: HostChannelMessage, body?: string): void =>
  sendFrame(socket, encodeHostChannelFrame(header, body));

/** Events have no flow control, so a client that falls far behind reconnects and replays. */
const sendEvent = (socket: HostChannelSocket, frame: Uint8Array): void => {
  if (socket.bufferedAmount() > EVENT_BUFFER_LIMIT_BYTES) {
    closeChannel(socket, 1013, "Host channel consumer cannot keep up.");
    return;
  }
  sendFrame(socket, frame);
};

/** Git bounds the patch bytes at the source. The remaining records grow with the number of files. */
const GIT_FILE_LIST_REPLIES = new Set([
  "git_get_worktree_status",
  "git_get_local_changes",
  "git_change_selection",
]);
const createResponder = (socket: HostChannelSocket): HostChannelResponder<HostChannelResult> => {
  const { options } = socket.data;
  const responderOptions: HostChannelResponderOptions<HostChannelResult> = {
    invoke: options.media
      ? options.media.previews.attach(options, options.media.origin, socket.data.stops)
      : options.invoke,
    isCancellable: isHostReadCommand,
    announceLargeResults: options.probeEnabled === true,
    refusal: () => options.refusal(),
    reportFailure: (cause) => options.reportFailure(cause),
  };
  if (options.maxReplyBytes !== undefined) {
    responderOptions.maxReplyBytes = (command) =>
      command && GIT_FILE_LIST_REPLIES.has(command) ? undefined : options.maxReplyBytes;
  }
  return createHostChannelResponder(
    {
      send: (frame) => socket.data.closed || sendOnSocket(socket, frame),
      bufferedAmount: () => socket.bufferedAmount(),
      isClosed: () => socket.data.closed,
      fail: (reason) => closeChannel(socket, 1011, reason),
    },
    responderOptions,
  );
};

/** The responder of an open socket. */
const responderOf = (socket: HostChannelSocket): HostChannelResponder<HostChannelResult> => {
  const { responder } = socket.data;
  if (!responder) throw new Error("The host channel got a message before it opened.");
  return responder;
};

const sendResult = (socket: HostChannelSocket, id: number, result: HostChannelResult): void =>
  responderOf(socket).sendResult(id, result);

/** Starts a fiber that the socket stops when it closes. */
const forkUntilClose = <A>(
  socket: HostChannelSocket,
  stream: Stream.Stream<A, unknown>,
  deliver: (value: A) => void,
  onFailure: (cause: unknown) => void,
): (() => void) => {
  const fiber = Effect.runFork(
    stream.pipe(
      Stream.runForEach((value) => Effect.sync(() => deliver(value))),
      Effect.catch((cause) => Effect.sync(() => onFailure(cause))),
    ),
  );
  const stop = () => {
    socket.data.stops.delete(stop);
    Effect.runFork(Fiber.interrupt(fiber));
  };
  socket.data.stops.add(stop);
  return stop;
};

const openEvents = (socket: HostChannelSocket, request: EventsOpenRequest): void => {
  const { hostEvents, notifications, refusal, reportFailure } = socket.data.options;
  if (socket.data.eventsOpened) {
    responderOf(socket).refuse(
      request.id,
      remoteFailure(
        "invalid_protocol",
        "Host events are already open on this channel.",
        "Open host events once per channel.",
      ),
    );
    return;
  }
  socket.data.eventsOpened = true;
  const previous = request.cursor;
  // A cursor from another host process cannot be replayed. Its observers read current state.
  const hostChanged = previous !== null && previous.hostEpoch !== hostEvents.hostEpoch;
  const replay =
    previous && !hostChanged
      ? hostEvents.replayAfter(previous.hostEventId)
      : { events: [], gaps: [] };
  const hides = socket.data.options.hidesNoProject === true;
  for (const event of replay.events)
    if (!(hides && event.noProject)) sendFrame(socket, event.frame);
  const opened: HostEventsOpened = {
    hostEpoch: hostEvents.hostEpoch,
    hostEventId: hostEvents.currentEventId(),
    hostChanged,
    gaps: replay.gaps,
  };
  sendResult(socket, request.id, opened);
  // Replay, result, and subscription run in one turn, so no event falls between them.
  socket.data.stops.add(
    hostEvents.subscribe((event) => {
      if (!(hides && event.noProject)) sendEvent(socket, event.frame);
    }),
  );
  forkUntilClose(
    socket,
    notifications.subscribe({ cursor: request.notificationCursor }),
    (frame) => {
      if (!(hides && isNoProjectNotification(frame)))
        sendEvent(socket, encodeHostChannelFrame({ type: "notification", frame }));
    },
    (cause) => {
      if (socket.data.closed) return;
      // Host shutdown ends notifications before the listener closes.
      if (refusal() === null) reportFailure(cause);
      closeChannel(socket, 1011, "Notification delivery stopped.");
    },
  );
};

const leaseSink = (socket: HostChannelSocket, subscriptionId: string): TaskEventFrameSink => ({
  desiredSize: () =>
    socket.data.closed ? null : TASK_FRAME_BUFFER_BYTES - socket.bufferedAmount(),
  write: (frame) => send(socket, { type: "task_frame", subscriptionId, frame }),
  close: () => {
    socket.data.leases.delete(subscriptionId);
  },
});

const attachLease = (socket: HostChannelSocket, lease: TaskEventLease): void => {
  const { leases } = socket.data.options;
  const { subscriptionId } = lease;
  // Attach closes the previous sink first, which can belong to this socket.
  const generation = leases.attach(lease, leaseSink(socket, subscriptionId));
  socket.data.leases.set(subscriptionId, generation);
};

/** The owned lease, or a refusal that tells the client to subscribe again. */
const ownedLease = (socket: HostChannelSocket, id: number, subscriptionId: string) => {
  const lease = socket.data.options.leases.get(subscriptionId);
  if (!lease) {
    responderOf(socket).refuse(
      id,
      remoteFailure(
        "connection_expired",
        "Task subscription is expired or belongs to another connection.",
        "Create a task subscription on this connection.",
      ),
    );
  }
  return lease;
};

const subscribeTaskEvents = (
  socket: HostChannelSocket,
  request: Extract<HostChannelRequestMessage, { method: "task_events.subscribe" }>,
): void => {
  const { leases, maxLeases, refusal } = socket.data.options;
  const refused = refusal();
  if (refused) {
    responderOf(socket).refuse(request.id, refused);
    return;
  }
  if (maxLeases !== undefined && leases.size >= maxLeases) {
    responderOf(socket).refuse(
      request.id,
      remoteFailure(
        "consumer_overflow",
        "Task subscription limit reached.",
        "Close unused subscriptions before retrying.",
      ),
    );
    return;
  }
  const subscriptionId = crypto.randomUUID();
  const lease = leases.create(request.input, subscriptionId);
  const result: TaskEventLeaseResult = {
    subscriptionId,
    replayBoundary: lease.hostSubscription.replayBoundary,
  };
  // The client registers the subscription from the result, so frames follow it.
  sendResult(socket, request.id, result);
  attachLease(socket, lease);
};

const observeRemoteAccess = (socket: HostChannelSocket, id: number): void => {
  const states = socket.data.options.remoteAccessStates;
  if (!states) {
    responderOf(socket).refuse(
      id,
      remoteFailure(
        "function_unavailable",
        "Remote control status is available only to the local operator.",
        "Open the local operator URL.",
      ),
    );
    return;
  }
  sendResult(socket, id, null);
  if (socket.data.remoteAccess) return;
  socket.data.remoteAccess = forkUntilClose(
    socket,
    states,
    (state) => send(socket, { type: "remote_access_state", state }),
    (cause) => {
      socket.data.options.reportFailure(cause);
      closeChannel(socket, 1011, "Remote control status delivery stopped.");
    },
  );
};

const handleRequest = (socket: HostChannelSocket, request: HostChannelRequestMessage): void => {
  const { leases } = socket.data.options;
  switch (request.method) {
    case "probe":
      if (socket.data.options.probeEnabled === false) {
        responderOf(socket).refuse(
          request.id,
          remoteFailure(
            "function_unavailable",
            "This connection did not request channel probes.",
            "Reconnect with channel probe support.",
          ),
        );
        return;
      }
      sendResult(socket, request.id, null);
      return;
    case "events.open":
      openEvents(socket, request);
      return;
    case "invoke":
      responderOf(socket).invoke(request);
      return;
    case "task_events.subscribe":
      subscribeTaskEvents(socket, request);
      return;
    case "task_events.attach": {
      const lease = ownedLease(socket, request.id, request.subscriptionId);
      if (!lease) return;
      sendResult(socket, request.id, null);
      attachLease(socket, lease);
      return;
    }
    case "task_events.ack": {
      const lease = ownedLease(socket, request.id, request.subscriptionId);
      if (!lease) return;
      try {
        leases.acknowledge(lease, request.cursor);
      } catch (cause) {
        responderOf(socket).refuse(
          request.id,
          remoteFailure(
            "invalid_protocol",
            `Task event acknowledgement was rejected: ${errorMessage(cause)}`,
            "Subscribe again from the last applied cursor.",
          ),
        );
        return;
      }
      sendResult(socket, request.id, null);
      return;
    }
    case "task_events.release": {
      const lease = leases.get(request.subscriptionId);
      if (lease) leases.delete(lease);
      socket.data.leases.delete(request.subscriptionId);
      sendResult(socket, request.id, null);
      return;
    }
    case "remote_access.observe":
      observeRemoteAccess(socket, request.id);
      return;
    case "remote_access.unobserve":
      socket.data.remoteAccess?.();
      socket.data.remoteAccess = null;
      sendResult(socket, request.id, null);
  }
};

const parseMessage = (raw: string | Buffer): HostChannelClientMessage | null =>
  parseJsonWith(hostChannelClientMessageSchema, raw.toString());

export const hostChannelWebSocketHandler = {
  open(socket: HostChannelSocket): void {
    socket.data.responder = createResponder(socket);
    const heartbeat = setInterval(
      () => sendFrame(socket, HEARTBEAT_FRAME),
      HOST_CHANNEL_HEARTBEAT_INTERVAL_MS,
    );
    heartbeat.unref?.();
    socket.data.stops.add(() => clearInterval(heartbeat));
    const { signal, initialEvents } = socket.data.options;
    if (signal) {
      const ended = () => closeChannel(socket, 1001, "Remote connection ended.");
      if (signal.aborted) return ended();
      signal.addEventListener("abort", ended, { once: true });
      socket.data.stops.add(() => signal.removeEventListener("abort", ended));
    }
    if (initialEvents) openEvents(socket, initialEvents);
  },
  message(socket: HostChannelSocket, raw: string | Buffer): void {
    if (socket.data.closed) return;
    const message = parseMessage(raw);
    if (!message) {
      closeChannel(socket, 1002, "Invalid host channel message.");
      return;
    }
    if (message.type === "cancel") {
      responderOf(socket).cancel(message.id);
      return;
    }
    handleRequest(socket, message);
  },
  drain(socket: HostChannelSocket): void {
    socket.data.responder?.drain();
    const { leases } = socket.data.options;
    for (const [subscriptionId, generation] of socket.data.leases) {
      const lease = leases.get(subscriptionId);
      if (lease) leases.resume(lease, generation);
    }
  },
  close(socket: HostChannelSocket): void {
    socket.data.closed = true;
    socket.data.responder?.close();
    // A stop can delete itself, which a Set iteration allows.
    for (const stop of socket.data.stops) stop();
    socket.data.remoteAccess = null;
    const { leases } = socket.data.options;
    // Leases outlive the socket for their expiry time, so a reconnect can attach them again.
    for (const [subscriptionId, generation] of socket.data.leases) {
      const lease = leases.get(subscriptionId);
      if (lease) leases.detach(lease, generation);
    }
    socket.data.leases.clear();
  },
};
