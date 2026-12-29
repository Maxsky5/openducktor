import { describe, expect, test } from "bun:test";
import { splitHostChannelFrame } from "@openducktor/contracts";
import {
  RUNNER_STREAM_LIMIT,
  runnerChannelMessageSchema,
  type RunnerStreamRequest,
} from "@openducktor/contracts/runner-link";
import type { LinkTransportEnd } from "../../ports/link-transport-port";
import type { RunnerStream } from "../../ports/runner-stream-port";
import { createInMemoryLinkTransport } from "./in-memory-link-transport";
import { createRunnerStreams } from "./runner-streams";

const request = (resource: RunnerStreamRequest["resource"]): RunnerStreamRequest => ({
  runnerId: crypto.randomUUID(),
  streamId: crypto.randomUUID(),
  resource,
});
const endpoint = (transport: LinkTransportEnd) => {
  const streams = createRunnerStreams(transport);
  transport.open({
    onClose: streams.close,
    onDrain: streams.drain,
    onFrame: (frame) => {
      const { header, body } = splitHostChannelFrame(frame);
      const parsed = runnerChannelMessageSchema.parse(JSON.parse(header));
      if (!("streamId" in parsed)) throw new Error("Missing stream ID.");
      streams.receive(parsed, body);
    },
  });
  return streams;
};
const CHUNK = 64 * 1024;
const WINDOW = 8 * CHUNK;
const preview = () => request({ purpose: "preview", path: "picture" });

/**
 * Two ends whose frames wait for `roundTrip`, as on a long link. The sockets take every byte at
 * once, so they never report a drain.
 */
const distantPair = () => {
  type Frame = { from: "server" | "runner"; frame: Uint8Array };
  let sent: Frame[] = [];
  const end = (from: Frame["from"]) => {
    const [transport] = createInMemoryLinkTransport();
    return createRunnerStreams({
      ...transport,
      bufferedAmount: () => 0,
      send(frame) {
        sent.push({ from, frame });
        return true;
      },
    });
  };
  const ends = { server: end("server"), runner: end("runner") };
  const deliver = (frames: Frame[]) => {
    for (const { from, frame } of frames) {
      const { header, body } = splitHostChannelFrame(frame);
      const parsed = runnerChannelMessageSchema.parse(JSON.parse(header));
      if (!("streamId" in parsed)) throw new Error("Missing stream ID.");
      ends[from === "server" ? "runner" : "server"].receive(parsed, body);
    }
  };
  /** Waits until both ends stop sending, and takes the frames. */
  const settle = async () => {
    for (let idle = 0, before = sent.length; idle < 3; before = sent.length) {
      await new Promise((resolve) => setImmediate(resolve));
      idle = sent.length === before ? idle + 1 : 0;
    }
    const frames = sent;
    sent = [];
    return frames;
  };
  const roundTrip = async () => {
    deliver(await settle());
    const frames = await settle();
    deliver(frames);
    return frames.map(({ frame }) => splitHostChannelFrame(frame));
  };
  const open = async (id: number) => {
    const file = preview();
    const pending = ends.server.expect(id, file);
    const writer = ends.runner.accept(id, file);
    deliver(await settle());
    return { writer, reader: await pending.opened, streamId: file.streamId };
  };
  return { ...ends, open, roundTrip };
};
const readAll = async (stream: RunnerStream) => {
  let size = 0;
  for (let chunk = await stream.read(); chunk; chunk = await stream.read()) size += chunk.length;
  return size;
};
const pair = () => {
  const [a, b] = createInMemoryLinkTransport();
  return {
    server: endpoint(a),
    runner: endpoint(b),
    close: () => a.close(new Error("Disconnected")),
  };
};

describe("runner streams", () => {
  test("a paused file reader cannot block a terminal in either direction", async () => {
    const { server, runner } = pair();
    const file = request({ purpose: "preview", path: "a" });
    const pending = server.expect(1, file);
    const upload = runner.accept(1, file);
    const download = await pending.opened;
    const bytes = Buffer.alloc(3 * WINDOW + 1000, 0xab);
    let complete = false;
    const sending = upload.write(bytes).then(() => {
      upload.end();
      complete = true;
    });
    // The reader takes one chunk and pauses. The link then holds one window of the file.
    const first = await download.read();
    const term = request({ purpose: "terminal" });
    const terminal = server.expect(2, term);
    const right = runner.accept(2, term);
    const left = await terminal.opened;
    const [input, output] = await Promise.all([
      left.read(),
      right.read(),
      left.write(Uint8Array.of(12)),
      right.write(Uint8Array.of(13)),
    ]);
    expect(input).toEqual(Uint8Array.of(13));
    expect(output).toEqual(Uint8Array.of(12));
    expect(complete).toBe(false);
    left.end();
    expect(await right.read()).toBeNull();
    await Promise.all([left.read(), right.write(Uint8Array.of(2))]);
    right.end();
    expect(await left.read()).toBeNull();
    const chunks = first ? [first] : [];
    for (let chunk = await download.read(); chunk; chunk = await download.read()) {
      expect(chunk.length).toBeLessThanOrEqual(CHUNK);
      chunks.push(chunk);
    }
    await sending;
    expect(Buffer.concat(chunks).equals(bytes)).toBe(true);
    download.end();
  });
  test("keeps the terminal streams open when the file transfers reach their limit", async () => {
    const { server, runner, close } = pair();
    try {
      for (let id = 0; id < RUNNER_STREAM_LIMIT; id++) {
        const file = preview();
        const pending = server.expect(id, file);
        runner.accept(id, file);
        await pending.opened;
      }
      expect(() => server.expect(100, preview())).toThrow("Too many");
      for (let id = 200; id < 200 + RUNNER_STREAM_LIMIT; id++) {
        const term = request({ purpose: "terminal" });
        const opened = server.expect(id, term).opened;
        const peer = runner.accept(id, term);
        const stream = await opened;
        const [input] = await Promise.all([peer.read(), stream.write(Uint8Array.of(7))]);
        expect(input).toEqual(Uint8Array.of(7));
      }
      expect(() => server.expect(300, request({ purpose: "terminal" }))).toThrow("Too many");
    } finally {
      close();
    }
  });

  test("a transfer uses its whole window in each round trip", async () => {
    const link = distantPair();
    const { writer, reader } = await link.open(1);
    const read = readAll(reader);
    let written = false;
    void writer.write(new Uint8Array(4 * WINDOW)).then(() => {
      writer.end();
      written = true;
    });
    let roundTrips = 0;
    while (!written) {
      await link.roundTrip();
      roundTrips++;
    }
    await link.roundTrip();
    expect(await read).toBe(4 * WINDOW);
    expect(roundTrips).toBe(4);
  });

  test("transfers send one chunk each in turn", async () => {
    const link = distantPair();
    const files = [await link.open(1), await link.open(2)];
    const work = files.flatMap(({ writer, reader }) => [
      writer.write(new Uint8Array(WINDOW)),
      readAll(reader),
    ]);
    const chunks = (await link.roundTrip()).filter(({ body }) => body);
    const [first, second] = files.map(({ streamId }) => streamId);
    expect(chunks.map(({ header }) => JSON.parse(header).streamId)).toEqual(
      Array.from({ length: WINDOW / CHUNK }, (_, index) => (index % 2 ? second : first)),
    );
    link.server.close();
    link.runner.close();
    await Promise.allSettled(work);
  });

  test("transfers share the window, and a paused reader stops at its share", async () => {
    const link = distantPair();
    const files = [await link.open(1), await link.open(2)];
    const writes = files.map(({ writer }) => writer.write(new Uint8Array(4 * WINDOW)));
    const [paused, active] = files;
    if (!paused || !active) throw new Error("Missing transfer.");
    await Promise.all([paused.reader.read(), link.roundTrip()]);
    void readAll(active.reader).catch(() => {});
    const received = new Map<string, number>();
    for (let trip = 0; trip < 4; trip++) {
      for (const { header, body } of await link.roundTrip()) {
        const { streamId } = JSON.parse(header);
        received.set(streamId, (received.get(streamId) ?? 0) + (body?.length ?? 0));
      }
    }
    expect(received.get(active.streamId)).toBe(4 * (WINDOW / 2));
    // The paused reader took one chunk. Its unread data stays in its share of the window.
    expect(received.get(paused.streamId) ?? 0).toBeLessThanOrEqual(WINDOW / 2);
    link.server.close();
    link.runner.close();
    await Promise.allSettled(writes);
  });

  test("mismatched request and purpose, and data without credit, reset only the affected stream", async () => {
    const { server, runner } = pair();
    for (const wrong of ["purpose", "request"]) {
      const file = request({ purpose: "preview", path: "a" });
      const pending = server.expect(1, file);
      runner.accept(
        wrong === "request" ? 9 : 1,
        wrong === "purpose" ? { ...file, resource: { purpose: "terminal" } } : file,
      );
      await expect(pending.opened).rejects.toThrow("Unexpected");
    }
    const term = request({ purpose: "terminal" });
    const pending = server.expect(2, term);
    const peer = runner.accept(2, term);
    const stream = await pending.opened;
    server.receive({ type: "data", streamId: term.streamId }, Uint8Array.of(5));
    await expect(stream.read()).rejects.toThrow("Unexpected");
    await expect(peer.write(Uint8Array.of(5))).rejects.toThrow("Unexpected");
  });
  test("a transport that closes during a large write does not send another chunk on drain", async () => {
    let sends = 0;
    let closed = false;
    const [endpoint] = createInMemoryLinkTransport();
    const streams = createRunnerStreams({
      ...endpoint,
      isClosed: () => closed,
      send(frame) {
        const { body } = splitHostChannelFrame(frame);
        if (!body) return true;
        sends++;
        closed = true;
        streams.close();
        return false;
      },
    });
    const writes = [1, 2].map((id) => {
      const file = request({ purpose: "preview", path: "picture" });
      const stream = streams.accept(id, file);
      streams.receive({ type: "credit", streamId: file.streamId, bytes: 1024 }, null);
      return stream.write(new Uint8Array(4096));
    });
    const results = await Promise.allSettled(writes);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    streams.drain();
    await Promise.resolve();
    expect(sends).toBe(1);
  });

  test("link loss rejects pending reads and writes and releases streams", async () => {
    const { server, runner, close } = pair();
    const term = request({ purpose: "terminal" });
    const pending = server.expect(5, term);
    runner.accept(5, term);
    const stream = await pending.opened;
    const done = Promise.allSettled([stream.write(Uint8Array.of(1)), stream.read()]);
    close();
    expect((await done).map((result) => result.status)).toEqual(["rejected", "rejected"]);
  });
});
