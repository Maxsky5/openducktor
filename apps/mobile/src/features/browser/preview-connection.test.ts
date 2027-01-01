import { expect, test } from "bun:test";
import {
  encodeHostChannelFrame,
  encodeHostChannelBytesFrame,
  splitHostChannelFrame,
} from "@openducktor/contracts";
import { createTestHostConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { connectPreview } from "./preview-connection";

test("the browser port uses the selected runner, waits for credit and closes on revocation", async () => {
  const id = crypto.randomUUID();
  const greeting = [5, 1, 0, 5, 1, 0, 1, 127, 0, 0, 1, 11, 184];
  const pageWrites: number[][] = [];
  const upstream: number[] = [];
  const admitted = Promise.withResolvers<void>();
  const sent = Promise.withResolvers<void>();
  const controller = new AbortController();
  let closed = false;
  const host = createTestHostConnection({
    connectRunnerStream: async (_signal, receive) => ({
      clientId: "test",
      close() {},
      async send(bytes) {
        const { header, body } = splitHostChannelFrame(bytes);
        if (!body) {
          expect(JSON.parse(header)).toEqual({
            type: "open",
            runnerId: id,
            resource: { purpose: "port", host: "127.0.0.1", port: 3000 },
          });
          admitted.resolve();
          receive(encodeHostChannelFrame({ type: "credit", bytes: 2 }));
        } else {
          upstream.push(...body);
          receive(encodeHostChannelBytesFrame({ type: "data" }, Uint8Array.of(42)));
          sent.resolve();
        }
      },
    }),
  });
  const preview = connectPreview(
    {
      readExactly: async (n) => Uint8Array.from(greeting.splice(0, n)),
      async read(limit) {
        expect(limit).toBe(2);
        return Uint8Array.of(1, 2);
      },
      async write(bytes) {
        pageWrites.push([...bytes]);
      },
      close() {
        closed = true;
      },
    },
    host,
    id,
    controller.signal,
  );
  await admitted.promise;
  await sent.promise;
  await Promise.resolve();
  controller.abort();
  await preview;
  expect(closed).toBeTrue();
  expect(pageWrites).toEqual([[5, 0], [5, 0, 0, 1, 0, 0, 0, 0, 0, 0], [42]]);
  expect(upstream).toEqual([1, 2]);
});

test.each([
  ["", "Connection: close\r\n"],
  ["Connection: keep-alive\r\n", "Connection: close\r\n"],
  [
    "Connection: Upgrade\r\nUpgrade: websocket\r\n",
    "Connection: Upgrade\r\nUpgrade: websocket\r\n",
  ],
])(
  "WebKit restores the authority and preserves the body with headers %j",
  async (connection, expected) => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const prefix = [5, 1, 0, 5, 1, 0, 3, 9, ...encode("odtp.test"), 11, 184];
    const chunks = [
      encode("POST / HTTP/1.1\r\nHost: od"),
      encode(`tp.test:3000\r\nOrigin: http://odtp.test:3000\r\n${connection}\r\nodtp.test`),
    ];
    const credit = chunks.reduce((size, chunk) => size + chunk.length, 0);
    const sent: Uint8Array[] = [];
    const host = createTestHostConnection({
      connectRunnerStream: async (_signal, receive) => ({
        clientId: "device",
        close() {},
        async send(frame) {
          const { header, body } = splitHostChannelFrame(frame);
          if (body) {
            expect(body.length).toBeLessThanOrEqual(credit);
            sent.push(body);
            receive(encodeHostChannelFrame({ type: "credit", bytes: body.length }));
          } else {
            expect(JSON.parse(header).resource.host).toBe("localhost");
            receive(encodeHostChannelFrame({ type: "credit", bytes: credit }));
          }
        },
      }),
    });
    await connectPreview(
      {
        readExactly: async (n) => Uint8Array.from(prefix.splice(0, n)),
        read: async () => chunks.shift() ?? null,
        write: async () => {},
        close() {},
      },
      host,
      "runner",
      new AbortController().signal,
      "localhost",
    );
    expect(Buffer.concat(sent).toString()).toBe(
      `POST / HTTP/1.1\r\nHost: localhost:3000\r\nOrigin: http://localhost:3000\r\n${expected}\r\nodtp.test`,
    );
  },
);

test("a refused port reports the runner error and closes the preview", async () => {
  const greeting = [5, 1, 0, 5, 1, 0, 1, 127, 0, 0, 1, 11, 184];
  let closed = false;
  const host = createTestHostConnection({
    connectRunnerStream: async (_signal, receive) => ({
      clientId: "test",
      close() {},
      async send() {
        receive(
          encodeHostChannelFrame({
            type: "failed",
            error: { kind: "host", response: { message: "Runner port refused." } },
          }),
        );
      },
    }),
  });
  const result = connectPreview(
    {
      readExactly: async (n) => Uint8Array.from(greeting.splice(0, n)),
      read: async () => null,
      write: async () => {},
      close() {
        closed = true;
      },
    },
    host,
    crypto.randomUUID(),
    new AbortController().signal,
  );
  await expect(result).rejects.toThrow("Runner port refused.");
  expect(closed).toBe(true);
});
