import {
  TERMINAL_PROTOCOL_VERSION,
  type TerminalFailure,
  type TerminalRef,
  type TerminalServerMessage,
  type TerminalSummary,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { TerminalPtyError, TerminalProducerHandle } from "../../ports/terminal-pty-port";
import { TERMINAL_LIMITS } from "./terminal-limits";
import { TerminalScreenBusyError, type TerminalScreenSnapshot } from "./terminal-screen-state";
import { createSerialLane } from "../../effect/serial-gate";

const OUTPUT_CHUNK_BYTES = 64 * 1024;
const EMPTY_PAYLOAD = new Uint8Array(0);

type ReplayChunk = {
  sequenceStart: number;
  sequenceEnd: number;
  data: Uint8Array;
};

type TerminalAttachment = {
  attachmentId: string;
  sink: (event: TerminalServerMessage, payload: Uint8Array) => void;
  acknowledgedSequence: number;
  deliveredSequence: number;
  pendingBytes: number;
  restoredSequence: number;
  /** The end of the output at the attach. Only output up to here is a replay. */
  replaySequenceEnd: number;
  replaySummary: TerminalSummary | null;
};

export type TerminalSessionAttachInput = {
  terminalId: string;
  attachmentId: string;
  lastConsumedSequence: number | null;
  sink: TerminalAttachment["sink"];
};

type TerminalOutputEvent =
  | { type: "attachments_empty" }
  | { type: "overflow" }
  | { type: "pause_requested" }
  | { type: "resume_requested" };

export type TerminalOutputEvents = TerminalOutputEvent[];

type TerminalDeliveryResult = {
  delivered: boolean;
  events: TerminalOutputEvents;
};

export class TerminalOutputStateError extends Error {
  constructor(
    readonly code: "attachment_not_found" | "invalid_ack" | "invalid_replay_position",
    message: string,
  ) {
    super(message);
    this.name = "TerminalOutputStateError";
  }
}

const event = (type: TerminalOutputEvent["type"]): TerminalOutputEvents => [{ type }];

const mergeEvents = (
  left: TerminalOutputEvents,
  right: TerminalOutputEvents,
): TerminalOutputEvents => {
  const existing = new Set(left.map((candidate) => candidate.type));
  return [...left, ...right.filter((candidate) => !existing.has(candidate.type))];
};

export class TerminalSessionOutput {
  private readonly replay: ReplayChunk[] = [];
  private replayBytes = 0;
  private sequence = 0;
  private readonly attachments = new Map<string, TerminalAttachment>();
  private paused = false;
  // oxlint-disable-next-line no-unused-private-class-members -- read inside Effect.gen({ self: this }) generators
  private producerPaused = false;
  private overflowed = false;
  private failureFrame: Extract<TerminalServerMessage, { type: "protocol_error" }> | null = null;
  private parserPendingBytes = 0;
  private screenFlushPending = false;
  private snapshotHolds = 0;
  private readonly flowOperations = createSerialLane();

  constructor(
    private readonly ref: TerminalRef,
    private readonly replayByteLimit: number,
    private readonly screenSnapshot: () => TerminalScreenSnapshot,
  ) {}

  get nextSequence(): number {
    return this.sequence;
  }

  get isOverflowed(): boolean {
    return this.overflowed;
  }

  get earliestRetainedSequence(): number {
    return this.replay[0]?.sequenceStart ?? this.sequence;
  }

  attach(
    input: TerminalSessionAttachInput,
    summary: TerminalSummary,
    handle: TerminalProducerHandle | null,
  ): TerminalOutputEvents {
    const requested = input.lastConsumedSequence ?? 0;
    if (requested > this.sequence) {
      throw new TerminalOutputStateError(
        "invalid_replay_position",
        `Terminal replay position ${requested} is beyond the published sequence ${this.sequence}.`,
      );
    }
    const attachment: TerminalAttachment = {
      attachmentId: input.attachmentId,
      sink: input.sink,
      acknowledgedSequence: requested,
      deliveredSequence: requested,
      pendingBytes: 0,
      restoredSequence: 0,
      replaySequenceEnd: this.sequence,
      replaySummary: summary,
    };
    const previous = this.attachments.get(input.attachmentId);
    this.attachments.set(input.attachmentId, attachment);
    try {
      this.publishTo(attachment, {
        version: TERMINAL_PROTOCOL_VERSION,
        type: "snapshot",
        ...this.ref,
        earliestRetainedSequence: this.earliestRetainedSequence,
        snapshotSequenceEnd: this.sequence,
        lifecycle: summary.lifecycle,
        title: summary.label,
        complete: requested >= this.earliestRetainedSequence,
      });
      return this.flush(attachment, handle);
    } catch (cause) {
      if (previous) this.attachments.set(input.attachmentId, previous);
      else this.attachments.delete(input.attachmentId);
      throw cause;
    }
  }

  publish(message: TerminalServerMessage): TerminalOutputEvents {
    let events: TerminalOutputEvents = [];
    // oxlint-disable-next-line unicorn/no-useless-spread -- delivery can change attachments
    for (const attachment of [...this.attachments.values()]) {
      events = mergeEvents(events, this.tryPublish(attachment, message).events);
    }
    return events;
  }

  publishFailure(failure: TerminalFailure): TerminalOutputEvents {
    this.failureFrame = {
      version: TERMINAL_PROTOCOL_VERSION,
      type: "protocol_error",
      ...this.ref,
      failure,
    };
    return this.publish(this.failureFrame);
  }

  accept(data: Uint8Array, handle: TerminalProducerHandle | null): TerminalOutputEvents {
    let events: TerminalOutputEvents = [];
    if (data.byteLength === 0 || this.overflowed) return events;
    for (let offset = 0; offset < data.byteLength; offset += OUTPUT_CHUNK_BYTES) {
      const bytes = data.slice(offset, Math.min(data.byteLength, offset + OUTPUT_CHUNK_BYTES));
      const chunk = this.append(bytes);
      // oxlint-disable-next-line unicorn/no-useless-spread -- delivery can change attachments
      for (const attachment of [...this.attachments.values()]) {
        const delivered = this.deliver(attachment, chunk, handle);
        events = mergeEvents(events, delivered.events);
      }
      if (events.some((candidate) => candidate.type === "overflow")) return events;
    }
    return events;
  }

  updateParserBacklog(bytes: number, handle: TerminalProducerHandle | null): TerminalOutputEvents {
    const wasBacklogged = this.parserPendingBytes > TERMINAL_LIMITS.resumeOutputBytes;
    this.parserPendingBytes = bytes;
    const pressure = bytes >= TERMINAL_LIMITS.pendingOutputBytes ? this.requestPause(handle) : [];
    const canResume =
      (wasBacklogged && bytes <= TERMINAL_LIMITS.resumeOutputBytes) ||
      (this.screenFlushPending && bytes === 0);
    return canResume ? mergeEvents(pressure, event("resume_requested")) : pressure;
  }

  acknowledge(attachmentId: string, sequenceEnd: number): void {
    const attachment = this.attachments.get(attachmentId);
    if (!attachment) {
      throw new TerminalOutputStateError(
        "attachment_not_found",
        `Terminal attachment not found: ${attachmentId}`,
      );
    }
    if (
      Number.isInteger(sequenceEnd) &&
      sequenceEnd >= 0 &&
      sequenceEnd < attachment.acknowledgedSequence &&
      sequenceEnd <= attachment.restoredSequence
    )
      return;
    if (
      !Number.isInteger(sequenceEnd) ||
      sequenceEnd < attachment.acknowledgedSequence ||
      sequenceEnd > attachment.deliveredSequence
    ) {
      throw new TerminalOutputStateError(
        "invalid_ack",
        "Terminal ACK is outside the delivered sequence range.",
      );
    }
    attachment.acknowledgedSequence = sequenceEnd;
    attachment.pendingBytes = attachment.deliveredSequence - sequenceEnd;
  }

  detach(attachmentId: string): void {
    this.attachments.delete(attachmentId);
  }

  beginSnapshotHold(): void {
    this.snapshotHolds += 1;
    this.paused = true;
  }

  endSnapshotHold(): TerminalOutputEvents {
    if (this.snapshotHolds === 0) throw new Error("Terminal screen snapshot hold is not active.");
    this.snapshotHolds -= 1;
    return this.snapshotHolds === 0 ? event("resume_requested") : [];
  }

  resumeIfUnblocked(
    handle: TerminalProducerHandle | null,
  ): Effect.Effect<TerminalOutputEvents, TerminalPtyError> {
    return this.flowOperations.run(this.resumeUnblocked(handle));
  }

  pauseIfRequested(
    handle: TerminalProducerHandle,
  ): Effect.Effect<TerminalOutputEvents, TerminalPtyError> {
    return this.flowOperations.run(
      Effect.gen({ self: this }, function* () {
        if (!this.paused || this.overflowed) return [];
        if (!this.producerPaused) {
          yield* handle.pauseOutput();
          this.producerPaused = true;
        }
        return yield* this.resumeUnblocked(handle);
      }),
    );
  }

  private resumeUnblocked(
    handle: TerminalProducerHandle | null,
  ): Effect.Effect<TerminalOutputEvents, TerminalPtyError> {
    return Effect.gen({ self: this }, function* () {
      if (this.snapshotHolds > 0) return [];
      if (this.paused) {
        if (
          this.parserPendingBytes > TERMINAL_LIMITS.resumeOutputBytes ||
          ![...this.attachments.values()].every(
            (candidate) => candidate.pendingBytes <= TERMINAL_LIMITS.resumeOutputBytes,
          )
        )
          return [];
        if (handle && this.producerPaused) yield* handle.resumeOutput();
        this.producerPaused = false;
        this.paused = false;
        if (
          this.parserPendingBytes >= TERMINAL_LIMITS.pendingOutputBytes ||
          [...this.attachments.values()].some(
            (candidate) => candidate.pendingBytes >= TERMINAL_LIMITS.pendingOutputBytes,
          )
        )
          return this.requestPause(handle);
      }
      let events: TerminalOutputEvents = [];
      // oxlint-disable-next-line unicorn/no-useless-spread -- flushing can change attachments
      for (const attachment of [...this.attachments.values()]) {
        if (attachment.deliveredSequence < this.sequence || attachment.replaySummary) {
          events = mergeEvents(events, this.flush(attachment, handle));
        }
      }
      this.screenFlushPending = [...this.attachments.values()].some(
        (candidate) => candidate.deliveredSequence < this.earliestRetainedSequence,
      );
      return events;
    });
  }

  /** A new producer starts with its output unpaused. */
  clearProducerPause(): Effect.Effect<void> {
    return this.flowOperations.run(
      Effect.sync(() => {
        this.producerPaused = false;
      }),
    );
  }

  markOverflowed(): boolean {
    if (this.overflowed) return false;
    this.overflowed = true;
    return true;
  }

  private append(data: Uint8Array): ReplayChunk {
    const chunk = {
      sequenceStart: this.sequence,
      sequenceEnd: this.sequence + data.byteLength,
      data,
    };
    this.sequence = chunk.sequenceEnd;
    this.replay.push(chunk);
    this.replayBytes += data.byteLength;
    while (this.replayBytes > this.replayByteLimit) {
      const removed = this.replay.shift();
      if (!removed) break;
      this.replayBytes -= removed.data.byteLength;
    }
    return chunk;
  }

  private publishTo(
    attachment: TerminalAttachment,
    message: TerminalServerMessage,
    payload: Uint8Array = EMPTY_PAYLOAD,
  ): void {
    attachment.sink(message, payload);
  }

  private tryPublish(
    attachment: TerminalAttachment,
    message: TerminalServerMessage,
    payload: Uint8Array = EMPTY_PAYLOAD,
  ): TerminalDeliveryResult {
    try {
      this.publishTo(attachment, message, payload);
      return { delivered: true, events: [] };
    } catch {
      this.attachments.delete(attachment.attachmentId);
      return {
        delivered: false,
        events: this.attachments.size === 0 ? event("attachments_empty") : [],
      };
    }
  }

  private requestPause(handle: TerminalProducerHandle | null): TerminalOutputEvents {
    if (this.paused || !handle) return [];
    if (!handle.supportsOutputPause) return event("overflow");
    this.paused = true;
    return event("pause_requested");
  }

  private deliver(
    attachment: TerminalAttachment,
    chunk: ReplayChunk,
    handle: TerminalProducerHandle | null,
  ): TerminalDeliveryResult {
    if (chunk.sequenceEnd <= attachment.deliveredSequence) {
      return { delivered: true, events: [] };
    }
    if (chunk.sequenceStart > attachment.deliveredSequence) {
      return { delivered: false, events: this.requestPause(handle) };
    }
    const start = Math.max(chunk.sequenceStart, attachment.deliveredSequence);
    const payload = chunk.data.subarray(start - chunk.sequenceStart);
    if (attachment.pendingBytes + payload.byteLength > TERMINAL_LIMITS.pendingOutputBytes) {
      return { delivered: false, events: this.requestPause(handle) };
    }
    const published = this.tryPublish(
      attachment,
      {
        version: TERMINAL_PROTOCOL_VERSION,
        type: "output",
        ...this.ref,
        sequenceStart: start,
        sequenceEnd: chunk.sequenceEnd,
        replay: chunk.sequenceEnd <= attachment.replaySequenceEnd,
      },
      payload,
    );
    if (!published.delivered) return published;
    attachment.deliveredSequence = chunk.sequenceEnd;
    attachment.pendingBytes = attachment.deliveredSequence - attachment.acknowledgedSequence;
    const pressure =
      attachment.pendingBytes >= TERMINAL_LIMITS.pendingOutputBytes
        ? this.requestPause(handle)
        : [];
    return { delivered: true, events: mergeEvents(published.events, pressure) };
  }

  private flush(
    attachment: TerminalAttachment,
    handle: TerminalProducerHandle | null = null,
  ): TerminalOutputEvents {
    let events: TerminalOutputEvents = [];
    const earliest = this.earliestRetainedSequence;
    if (attachment.deliveredSequence < earliest) {
      let snapshot: TerminalScreenSnapshot;
      try {
        snapshot = this.screenSnapshot();
      } catch (cause) {
        if (cause instanceof TerminalScreenBusyError) {
          this.screenFlushPending = true;
          return events;
        }
        const message = cause instanceof Error ? cause.message : String(cause);
        const failed = this.tryPublish(attachment, {
          version: TERMINAL_PROTOCOL_VERSION,
          type: "protocol_error",
          ...this.ref,
          failure: {
            code: "protocol_error",
            message,
            terminalId: this.ref.terminalId,
          },
        });
        this.attachments.delete(attachment.attachmentId);
        return mergeEvents(
          failed.events,
          this.attachments.size === 0 ? event("attachments_empty") : [],
        );
      }
      this.screenFlushPending = false;
      const published = this.tryPublish(
        attachment,
        {
          version: TERMINAL_PROTOCOL_VERSION,
          type: "screen_restore",
          ...this.ref,
          sequenceEnd: this.sequence,
          columns: snapshot.columns,
          rows: snapshot.rows,
          precedingJoinState: snapshot.precedingJoinState,
        },
        snapshot.payload,
      );
      events = mergeEvents(events, published.events);
      if (!published.delivered) return events;
      attachment.deliveredSequence = this.sequence;
      attachment.acknowledgedSequence = this.sequence;
      attachment.restoredSequence = this.sequence;
      attachment.pendingBytes = 0;
    }
    for (const chunk of this.replay) {
      const delivered = this.deliver(attachment, chunk, handle);
      events = mergeEvents(events, delivered.events);
      if (!delivered.delivered) return events;
    }
    const summary = attachment.replaySummary;
    if (!summary) return events;
    attachment.replaySummary = null;
    if (summary.exit) {
      const published = this.tryPublish(attachment, {
        version: TERMINAL_PROTOCOL_VERSION,
        type: "lifecycle",
        ...this.ref,
        lifecycle: summary.lifecycle,
        exitCode: summary.exit.exitCode,
        signal: summary.exit.signal,
        finalSequence: summary.exit.finalSequence,
      });
      events = mergeEvents(events, published.events);
      if (!published.delivered) return events;
    }
    if (this.failureFrame) {
      events = mergeEvents(events, this.tryPublish(attachment, this.failureFrame).events);
    }
    return events;
  }
}
