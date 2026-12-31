import {
  STREAM_CHUNK_BYTES as CHUNK,
  encodeHostChannelBytesFrame,
  encodeHostChannelFrame,
} from "@openducktor/contracts";
import {
  RUNNER_STREAM_LIMIT,
  type RunnerStreamHeader,
  type RunnerStreamRequest,
} from "@openducktor/contracts/runner-link";
import type { RunnerStream } from "../../ports/runner-stream-port";
import type { LinkTransportEnd } from "../../ports/link-transport-port";

/**
 * The file transfers of a link share this receive window, so a transfer continues while its next
 * credit is on the way. A slow link queues up to one window in front of terminal and session data.
 */
const BULK_WINDOW = 8 * CHUNK;
const BULK_LIMIT = 4 * CHUNK;
const INTERACTIVE_LIMIT = 8 * CHUNK;

type Write = { bytes: Uint8Array; offset: number; done: PromiseWithResolvers<void> };
type Open = Extract<RunnerStreamHeader, { type: "open" }>;
type State = {
  open: Open;
  stream: RunnerStream & { discard(): void };
  ready: PromiseWithResolvers<RunnerStream> | null;
  readCredit: number;
  writeCredit: number;
  /** The data that arrived and that no reader took. The window of the stream bounds it. */
  chunks: Uint8Array[];
  buffered: number;
  reader: PromiseWithResolvers<Uint8Array | null> | null;
  writer: Write | null;
  remoteEnd: boolean;
  localEnd: boolean;
  failure: Error | null;
};

const streamClass = (purpose: Open["purpose"]) =>
  purpose === "port" || purpose === "browser_view" || purpose === "terminal" ? purpose : "transfer";
const isTerminal = ({ open }: State) => open.purpose === "terminal";

/** The link holds at most one window of unread data per stream. Writes wait on the producer. */
export const createRunnerStreams = (
  transport: LinkTransportEnd,
  side: "server" | "runner" = "runner",
) => {
  const streams = new Map<string, State>();
  const writers = new Set<State>();
  let scheduled = false;
  const send = (header: RunnerStreamHeader, body?: Uint8Array) => {
    const frame = body ? encodeHostChannelBytesFrame(header, body) : encodeHostChannelFrame(header);
    if (!transport.send(frame) && !transport.isClosed())
      transport.close(new Error("Cannot send runner stream data."));
  };
  const release = (state: State, error: Error, notify: boolean) => {
    if (streams.get(state.open.streamId) !== state) return;
    streams.delete(state.open.streamId);
    writers.delete(state);
    state.failure = error;
    state.reader?.reject(error);
    state.writer?.done.reject(error);
    state.writer = null;
    state.ready?.reject(error);
    state.chunks = [];
    state.buffered = 0;
    if (notify) send({ type: "reset", streamId: state.open.streamId, reason: error.message });
  };
  const finish = (state: State) => {
    if (state.localEnd && state.remoteEnd && !state.buffered) streams.delete(state.open.streamId);
  };
  const canSend = (state: State) =>
    state.writer !== null &&
    state.writeCredit > 0 &&
    transport.bufferedAmount() <
      (isTerminal(state) || (side === "server" && state.open.purpose === "browser_view")
        ? INTERACTIVE_LIMIT
        : BULK_LIMIT);
  const drain = () => {
    scheduled = false;
    // One chunk per ready writer per turn. Leave room for terminal traffic above the bulk limit.
    const ready = [...writers];
    for (const state of ready) {
      const { writer, open } = state;
      if (!writer || !canSend(state)) continue;
      writers.delete(state);
      const size = Math.min(state.writeCredit, CHUNK, writer.bytes.length - writer.offset);
      send(
        { type: "data", streamId: open.streamId },
        writer.bytes.subarray(writer.offset, writer.offset + size),
      );
      if (state.failure) continue;
      state.writeCredit -= size;
      writer.offset += size;
      if (writer.offset === writer.bytes.length) {
        state.writer = null;
        writer.done.resolve();
      } else writers.add(state);
    }
    // A transport that took every byte reports no drain. Other events run between the turns.
    if ([...writers].some(canSend)) {
      scheduled = true;
      setImmediate(drain);
    }
  };
  const schedule = () => {
    if (scheduled || !writers.size) return;
    scheduled = true;
    queueMicrotask(drain);
  };
  const streamsLike = (kind: ReturnType<typeof streamClass>) =>
    [...streams.values()].filter((state) => streamClass(state.open.purpose) === kind).length;
  /** Tops up the credit of a stream for each chunk that its reader took. */
  const grant = (state: State) => {
    if (state.remoteEnd) return;
    // Each transfer gets the same share of the window, in whole chunks and at least one.
    const share = isTerminal(state)
      ? 1
      : Math.floor(BULK_WINDOW / CHUNK / streamsLike(streamClass(state.open.purpose)));
    const window = Math.max(1, share) * CHUNK;
    const bytes = window - state.readCredit - state.buffered;
    if (bytes < (state.reader ? 1 : CHUNK)) return;
    state.readCredit += bytes;
    send({ type: "credit", streamId: state.open.streamId, bytes });
  };
  const allocate = (
    requestId: number,
    { streamId, resource }: RunnerStreamRequest,
    ready: State["ready"],
  ) => {
    if (transport.isClosed()) throw new Error("The runner link is closed.");
    if (streams.has(streamId)) throw new Error("Duplicate runner stream ID.");
    if (
      streamsLike(streamClass(resource.purpose)) >=
      (resource.purpose === "port" ? 128 : RUNNER_STREAM_LIMIT)
    )
      throw new Error("Too many active runner streams. Close an unused stream and try again.");
    const state: State = {
      open: { type: "open", streamId, requestId, purpose: resource.purpose },
      ready,
      readCredit: 0,
      writeCredit: 0,
      chunks: [],
      buffered: 0,
      reader: null,
      writer: null,
      remoteEnd: false,
      localEnd: false,
      failure: null,
      stream: {
        async read() {
          if (state.failure) throw state.failure;
          if (state.reader) throw new Error("Runner stream already has a reader.");
          const chunk = state.chunks.shift();
          if (chunk) {
            state.buffered -= chunk.length;
            grant(state);
            finish(state);
            return chunk;
          }
          if (state.remoteEnd) return null;
          const reader = Promise.withResolvers<Uint8Array | null>();
          state.reader = reader;
          grant(state);
          return reader.promise;
        },
        async write(bytes) {
          if (state.failure) throw state.failure;
          if (state.localEnd || state.writer)
            throw new Error("Cannot start another write on this runner stream.");
          if (!bytes.length) return;
          const done = Promise.withResolvers<void>();
          state.writer = { bytes, offset: 0, done };
          writers.add(state);
          schedule();
          return done.promise;
        },
        end() {
          if (state.localEnd || state.failure) return;
          if (state.writer) throw new Error("Cannot end a runner stream during a write.");
          state.localEnd = true;
          send({ type: "end", streamId });
          finish(state);
        },
        reset: (reason) => release(state, new Error(reason), true),
        // The error reply ends the exchange. A reset would reach the reader before the cause.
        discard: () => release(state, new Error("The runner stream request failed."), false),
      },
    };
    streams.set(streamId, state);
    return state;
  };
  return {
    expect(requestId: number, request: RunnerStreamRequest) {
      const ready = Promise.withResolvers<RunnerStream>();
      const state = allocate(requestId, request, ready);
      return { opened: ready.promise, ended: () => state.remoteEnd, reset: state.stream.reset };
    },
    accept(requestId: number, request: RunnerStreamRequest) {
      const state = allocate(requestId, request, null);
      send(state.open);
      return state.stream;
    },
    receive(header: RunnerStreamHeader, body: Uint8Array | null) {
      const { streamId } = header;
      const state = streams.get(streamId);
      if (!state) {
        if (header.type !== "reset")
          send({ type: "reset", streamId, reason: "Unknown runner stream." });
        return;
      }
      const invalid = () =>
        state.stream.reset("Unexpected runner stream frame, owner or byte count.");
      if (header.type !== "data" && body !== null) return invalid();
      if (header.type === "reset") return release(state, new Error(header.reason), false);
      if (header.type === "open") {
        if (
          !state.ready ||
          state.open.purpose !== header.purpose ||
          state.open.requestId !== header.requestId
        )
          return invalid();
        state.ready.resolve(state.stream);
        state.ready = null;
        return;
      }
      if (state.ready) return invalid();
      if (header.type === "credit") {
        if (state.writeCredit + header.bytes > (isTerminal(state) ? CHUNK : BULK_WINDOW))
          return invalid();
        state.writeCredit += header.bytes;
        schedule();
        return;
      }
      if (state.remoteEnd) return invalid();
      if (header.type === "end") {
        state.remoteEnd = true;
        state.reader?.resolve(null);
        state.reader = null;
        finish(state);
        return;
      }
      if (!body?.length || body.length > CHUNK || body.length > state.readCredit) return invalid();
      state.readCredit -= body.length;
      if (state.reader) {
        state.reader.resolve(body);
        state.reader = null;
      } else {
        state.chunks.push(body);
        state.buffered += body.length;
      }
    },
    drain: schedule,
    close() {
      for (const state of streams.values())
        release(state, new Error("The runner link closed during a transfer."), false);
    },
  };
};
