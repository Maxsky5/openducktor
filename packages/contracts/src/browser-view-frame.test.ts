import { test, expect } from "bun:test";
import { createBrowserViewReader, encodeBrowserViewFrame } from "./browser-view-frame";
import { clientStreamResourceSchema, loopbackTarget } from "./runner-stream";

test("the view reader shares complete payloads and reassembles a split neighbor", () => {
  const picture = encodeBrowserViewFrame(
    { type: "picture", pictureId: 1, width: 400, height: 300, codec: "vp8" },
    Uint8Array.of(10, 0, 255),
  );
  const chunk = new Uint8Array([...picture, ...picture, ...picture.subarray(0, 6)]);
  const read = createBrowserViewReader(1024);
  const frames = [...read(chunk.subarray(0, 2)), ...read(chunk.subarray(2))];
  expect(frames).toHaveLength(2);
  for (const { body } of frames) {
    expect(body).toEqual(Uint8Array.of(10, 0, 255));
    expect(body?.buffer).toBe(chunk.buffer);
  }
  expect([...read(picture.subarray(6))]).toEqual([frames[0]]);
});

test("the view reader keeps split headers and picture bytes separate from the next message", () => {
  const first = encodeBrowserViewFrame(
    { type: "picture", pictureId: 1, width: 400, height: 300 },
    Uint8Array.of(255, 1, 2),
  );
  const second = encodeBrowserViewFrame({
    type: "page_state",
    acceptsInput: true,
    editable: false,
    cursor: "text",
  });
  const bytes = new Uint8Array([...first, ...second]);
  const read = createBrowserViewReader(1024);
  const parts = [
    ...read(bytes.slice(0, 2)),
    ...read(bytes.slice(2, first.length - 1)),
    ...read(bytes.slice(first.length - 1)),
  ];
  expect(parts).toHaveLength(2);
  expect(parts[0]?.body).toEqual(Uint8Array.of(255, 1, 2));
  expect(parts[1]?.body).toBeNull();
  expect(() => Array.from(read(new Uint8Array([0xff, 255, 255, 255])))).toThrow("frame size");
});
test("port streams accept only loopback names and addresses", () => {
  expect(loopbackTarget("App.LOCALHOST.")).toBe("127.0.0.1");
  expect(loopbackTarget("[::]")).toBe("::1");
  expect(loopbackTarget("127.15.0.5")).toBe("127.15.0.5");
  for (const host of [
    "localhost.example",
    "127.0.0.1.example",
    "[::2]",
    "10.0.0.1",
    "127.0.0.257",
    "host/localhost",
  ]) {
    expect(
      clientStreamResourceSchema.safeParse({ purpose: "port", host, port: 3000 }).success,
    ).toBe(false);
  }
});
