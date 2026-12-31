import { expect, test } from "bun:test";
import { Effect } from "effect";
import { HostOperationError } from "@openducktor/host";
import {
  encodeHostChannelFrame,
  encodeHostChannelBytesFrame,
  splitHostChannelFrame,
  streamSocketServerFrameSchema,
  STREAM_CHUNK_BYTES,
} from "@openducktor/contracts";
import { openClientStream } from "./client-stream-socket";

test("the relay returns credit only after a write and revocation ends the stream", async () => {
  const admission = new AbortController();
  const release = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<void>();
  const wrote = Promise.withResolvers<void>();
  const received = Promise.withResolvers<Uint8Array>();
  const stop = Promise.withResolvers<void>();
  const credits: number[] = [];
  const runnerId = crypto.randomUUID();
  const resource = { purpose: "port" as const, host: "localhost", port: 3000 };
  const session = openClientStream({
    data: {
      kind: "client_stream",
      admission: admission.signal,
      streamRunner: (id, target, transfer) =>
        Effect.promise(async (signal) => {
          expect(id).toBe(runnerId);
          expect(target).toEqual(resource);
          signal.addEventListener("abort", () => stop.resolve());
          await transfer(
            {
              read: async () => {
                await stop.promise;
                return null;
              },
              write: async (bytes) => {
                received.resolve(bytes);
                await release.promise;
              },
              end() {},
              reset() {},
            },
            signal,
          );
        }),
    },
    bufferedAmount: () => 0,
    close(code) {
      expect(code).toBe(1008);
    },
    send(bytes) {
      const header = streamSocketServerFrameSchema.parse(
        JSON.parse(splitHostChannelFrame(bytes).header),
      );
      if (header.type === "credit") {
        credits.push(header.bytes);
        if (credits.length === 1) opened.resolve();
        else wrote.resolve();
      } else expect(header.type).toBe("failed");
      return bytes.length;
    },
  });
  session.message(Buffer.from(encodeHostChannelFrame({ type: "open", runnerId, resource })));
  await opened.promise;
  const body = Uint8Array.of(19, 22);
  session.message(Buffer.from(encodeHostChannelBytesFrame({ type: "data" }, body)));
  expect(Array.from(await received.promise)).toEqual([19, 22]);
  expect(credits).toEqual([STREAM_CHUNK_BYTES]);
  release.resolve();
  await wrote.promise;
  expect(credits).toEqual([STREAM_CHUNK_BYTES, 2]);
  admission.abort();
  await stop.promise;
});

test("a runner exchange failure after admission stays a host error", async () => {
  const closed = Promise.withResolvers<void>();
  const frames: unknown[] = [];
  const session = openClientStream({
    data: {
      kind: "client_stream",
      streamRunner: (_id, _resource, transfer) =>
        Effect.gen(function* () {
          yield* Effect.promise((signal) =>
            transfer(
              { read: async () => null, write: async () => {}, end() {}, reset() {} },
              signal,
            ),
          );
          return yield* new HostOperationError({
            operation: "runner.stream",
            message: "Chrome stopped.",
          });
        }),
    },
    bufferedAmount: () => 0,
    close() {
      closed.resolve();
    },
    send(bytes) {
      frames.push(
        streamSocketServerFrameSchema.parse(JSON.parse(splitHostChannelFrame(bytes).header)),
      );
      return bytes.length;
    },
  });
  const resource = { purpose: "browser_view", clientId: "phone", tabId: crypto.randomUUID() };
  session.message(
    Buffer.from(encodeHostChannelFrame({ type: "open", runnerId: crypto.randomUUID(), resource })),
  );
  await closed.promise;
  expect(frames).toMatchObject([
    { type: "credit" },
    { type: "failed", error: { kind: "host", response: { message: "Chrome stopped." } } },
  ]);
});
