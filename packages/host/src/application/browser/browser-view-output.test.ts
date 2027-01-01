import { expect, test } from "bun:test";
import { Effect } from "effect";
import { browserViewServerSchema, createBrowserViewReader } from "@openducktor/contracts";
import { createBrowserViewOutput } from "./browser-view-output";

test("a slow picture keeps the click and the next hover but only the latest cursor", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const queued = Promise.withResolvers<void>();
  const received: string[] = [];
  const read = createBrowserViewReader(4096);
  const { send, reply, writer } = await Effect.runPromise(
    createBrowserViewOutput({
      async write(bytes) {
        for (const { header } of read(bytes)) {
          const message = browserViewServerSchema.parse(JSON.parse(header));
          if (message.type === "picture") {
            started.resolve();
            await release.promise;
          }
          if (message.type === "picker_target") received.push("target " + message.x);
          if (message.type === "page_state") received.push(message.cursor);
        }
      },
    }),
  );
  const tabId = crypto.randomUUID();
  const target = (x: number) => reply({ type: "picker_target", tabId, x, y: 5, target: null });
  const input = Effect.gen(function* () {
    send({ type: "picture", pictureId: 1, width: 800, height: 600 }, Uint8Array.of(255));
    yield* Effect.promise(() => started.promise);
    for (const cursor of ["pointer", "text"])
      send({ type: "page_state", acceptsInput: true, editable: true, cursor });
    queued.resolve();
    yield* target(10);
    yield* target(20);
  });
  const result = Effect.runPromise(Effect.raceFirst(input, writer));
  await queued.promise;
  release.resolve();
  await result;
  expect(received).toEqual(["text", "target 10", "target 20"]);
});

test("supersede raw captures before the encoder and preserve every encoded frame", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const encoded: number[] = [];
  const received: number[] = [];
  const read = createBrowserViewReader(4096);
  const output = await Effect.runPromise(
    createBrowserViewOutput({
      async write(bytes) {
        for (const { header, body } of read(bytes)) {
          const message = browserViewServerSchema.parse(JSON.parse(header));
          if (message.type !== "picture") continue;
          expect(message.codec).toBe("vp8");
          received.push(body![0]!);
        }
      },
    }),
  );
  const encode = (bytes: Uint8Array) =>
    Effect.promise(async () => {
      encoded.push(bytes[0]!);
      started.resolve();
      await release.promise;
      return bytes;
    });
  const send = (pictureId: number) =>
    output.send(
      { type: "picture", pictureId, width: 120, height: 80 },
      Uint8Array.of(pictureId),
      encode,
    );
  send(1);
  const input = Effect.gen(function* () {
    yield* Effect.promise(() => started.promise);
    send(2);
    send(3);
    release.resolve();
    yield* output.reply({ type: "tap_result", tapId: 1, editable: false });
  });
  await Effect.runPromise(Effect.raceFirst(input, output.writer));
  expect(encoded).toEqual([1, 3]);
  expect(received).toEqual(encoded);
});
