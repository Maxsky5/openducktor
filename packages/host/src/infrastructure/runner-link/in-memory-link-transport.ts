/** The receiver of one end of a link transport. */
type LinkTransportReceiver = {
  onFrame(frame: Uint8Array): void;
  /** The other end read every frame that this end sent. */
  onDrain(): void;
  onClose(cause: unknown): void;
};

/** One end of a frame transport between the server and a runner. */
export type LinkTransportEnd = {
  /** Queues one frame for the other end. Returns false when the transport is closed. */
  send(frame: Uint8Array): boolean;
  /** The bytes that this end sent and the other end did not read yet. */
  bufferedAmount(): number;
  isClosed(): boolean;
  /** Closes both ends. The other end gets `cause`. */
  close(cause: unknown): void;
  /** Starts the delivery of frames to `receiver`. Frames that arrived before wait for it. */
  open(receiver: LinkTransportReceiver): void;
};

type EndState = {
  receiver: LinkTransportReceiver | null;
  /** The frames that the other end sent to this end and this end did not read yet. */
  inbox: Uint8Array[];
  /** The bytes of `inbox`, which the sender sees as its buffered amount. */
  inboxBytes: number;
  flushScheduled: boolean;
};

/**
 * Creates the two connected ends of an in-memory link. An end delivers its frames to the other end
 * in order and in a later turn, as a socket does, so the flow control of result parts runs as on a
 * socket. The link has no heartbeat: it breaks only when an end closes it.
 */
export const createInMemoryLinkTransport = (): readonly [LinkTransportEnd, LinkTransportEnd] => {
  let closedBy: { cause: unknown } | null = null;
  const states: [EndState, EndState] = [
    { receiver: null, inbox: [], inboxBytes: 0, flushScheduled: false },
    { receiver: null, inbox: [], inboxBytes: 0, flushScheduled: false },
  ];

  const flush = (target: EndState, sender: EndState): void => {
    target.flushScheduled = false;
    const receiver = target.receiver;
    if (!receiver) return;
    // Frames sent before a close still arrive, as on a socket.
    let index = 0;
    try {
      while (index < target.inbox.length) {
        const frame = target.inbox[index];
        index += 1;
        if (!frame) continue;
        target.inboxBytes -= frame.byteLength;
        receiver.onFrame(frame);
      }
    } finally {
      if (index >= target.inbox.length) {
        target.inbox.length = 0;
      } else if (index > 0) {
        target.inbox.splice(0, index);
      }
    }
    if (!closedBy) sender.receiver?.onDrain();
  };

  const scheduleFlush = (target: EndState, sender: EndState): void => {
    if (target.flushScheduled || !target.receiver) return;
    target.flushScheduled = true;
    // A socket delivers in a later turn.
    queueMicrotask(() => flush(target, sender));
  };

  const end = (own: EndState, other: EndState): LinkTransportEnd => ({
    send: (frame) => {
      if (closedBy) return false;
      other.inbox.push(frame);
      other.inboxBytes += frame.byteLength;
      scheduleFlush(other, own);
      return true;
    },
    bufferedAmount: () => other.inboxBytes,
    isClosed: () => closedBy !== null,
    close: (cause) => {
      if (closedBy) return;
      closedBy = { cause };
      // The close arrives after the frames that each end sent before it.
      queueMicrotask(() => {
        for (const state of [own, other]) {
          if (state.receiver && state.inbox.length > 0) flush(state, state === own ? other : own);
          state.inbox = [];
          state.inboxBytes = 0;
        }
        for (const state of [own, other]) state.receiver?.onClose(cause);
      });
    },
    open: (receiver) => {
      own.receiver = receiver;
      if (closedBy) {
        const cause = closedBy.cause;
        queueMicrotask(() => receiver.onClose(cause));
        return;
      }
      if (own.inbox.length > 0) scheduleFlush(own, other);
    },
  });

  return [end(states[0], states[1]), end(states[1], states[0])];
};
