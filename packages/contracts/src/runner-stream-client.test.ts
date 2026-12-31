import { expect, test } from "bun:test";
import { createRunnerStreamClient } from "./runner-stream-client";
import { encodeHostChannelFrame, splitHostChannelFrame } from "./host-channel-schemas";
import { STREAM_CHUNK_BYTES } from "./runner-stream";

test("one write uses the available credit, respects the frame limit and resumes at the next byte", async () => {
  const client = createRunnerStreamClient(new AbortController().signal);
  const grant = (bytes: number) =>
    client.receive(encodeHostChannelFrame({ type: "credit", bytes }));
  const chunks: Uint8Array[] = [];
  const data = new Uint8Array(STREAM_CHUNK_BYTES + 3);
  data.set([1, 2, 3], STREAM_CHUNK_BYTES);
  grant(STREAM_CHUNK_BYTES + 1);
  const pending = client.write(data, (bytes) => {
    chunks.push(splitHostChannelFrame(bytes).body!);
  });
  expect(chunks.map((x) => x.length)).toEqual([STREAM_CHUNK_BYTES, 1]);
  grant(2);
  await pending;
  expect([...chunks[1]!, ...chunks[2]!]).toEqual([1, 2, 3]);
});

test("cancel releases a writer waiting for credit without sending more bytes", async () => {
  const controller = new AbortController();
  const client = createRunnerStreamClient(controller.signal);
  const pending = client.write(Uint8Array.of(42), () => {
    throw new Error("unexpected write");
  });
  controller.abort(new Error("preview closed"));
  await expect(pending).rejects.toThrow("preview closed");
});
