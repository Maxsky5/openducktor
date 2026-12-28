import { describe, expect, test } from "bun:test";
import { splitHostChannelFrame } from "@openducktor/contracts";
import {
  runnerChannelMessageSchema,
  type RunnerStreamRequest,
} from "@openducktor/contracts/runner-link";
import type { LinkTransportEnd } from "../../ports/link-transport-port";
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
    const bytes = Buffer.alloc(400_000, 0xab);
    let complete = false;
    const sending = upload.write(bytes).then(() => {
      upload.end();
      complete = true;
    });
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
    const chunks: Uint8Array[] = [];
    for (let chunk = await download.read(); chunk; chunk = await download.read()) {
      expect(chunk.length).toBeLessThanOrEqual(64 * 1024);
      chunks.push(chunk);
    }
    await sending;
    expect(Buffer.concat(chunks).equals(bytes)).toBe(true);
    download.end();
  });
  test("reserves room to open a terminal when bulk transfers reach the stream limit", async () => {
    const { server, runner, close } = pair();
    try {
      for (let id = 1; id < 32; id++) {
        const file = request({ purpose: "preview", path: "picture" });
        const pending = server.expect(id, file);
        runner.accept(id, file);
        await pending.opened;
      }
      expect(() => server.expect(32, request({ purpose: "preview", path: "picture" }))).toThrow(
        "Too many",
      );
      const term = request({ purpose: "terminal" });
      const opened = server.expect(33, term).opened;
      const peer = runner.accept(33, term);
      const stream = await opened;
      const [input] = await Promise.all([peer.read(), stream.write(Uint8Array.of(7))]);
      expect(input).toEqual(Uint8Array.of(7));
    } finally {
      close();
    }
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
