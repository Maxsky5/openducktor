/** The receiver of one end of a link transport. */
export type LinkTransportReceiver = {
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
