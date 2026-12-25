import { expect, test } from "bun:test";
import { once } from "node:events";
import { duplexPair, type Duplex } from "node:stream";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { nextTurn } from "./next-turn";
import { RelayTransport } from "./relay-transport";

// A pair of streams takes the place of the connection. What the transport does not read stays in the
// stream of the relay, so the tests see each byte that waits, and no socket buffer hides one.

const call = (id: number, text = "") =>
  `${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { text } })}\n`;
const answer = (id: number, text = ""): JSONRPCMessage => ({
  jsonrpc: "2.0",
  id,
  result: { text },
});

const startTransport = async (onCall: (id: number, transport: RelayTransport) => void) => {
  const [socket, relay] = duplexPair();
  const transport = new RelayTransport(socket);
  const pinged = Promise.withResolvers<void>();
  transport.onmessage = (message) => {
    if (!("method" in message) || !("id" in message)) return;
    if (message.method === "ping") pinged.resolve();
    else onCall(Number(message.id), transport);
  };
  await transport.start();
  return { relay, transport, pinged: pinged.promise };
};

/** The IDs of the answers that the relay reads from now on. */
const readAnswers = async (relay: Duplex, count: number): Promise<number[]> => {
  const ids: number[] = [];
  let received = "";
  for await (const chunk of relay) {
    received += String(chunk).replaceAll("\x04", "");
    const lines = received.split("\n");
    received = lines.pop() ?? "";
    ids.push(...lines.map((line) => JSON.parse(line).id));
    if (ids.length >= count) break;
  }
  return ids;
};

test("stops to read at the limit for the calls that wait, and starts all of them later", async () => {
  const started: number[] = [];
  let isReleased = false;
  const { relay, transport } = await startTransport((id) => {
    started.push(id);
    if (isReleased) void transport.send(answer(id));
  });
  for (let id = 1; id <= 125; id += 1)
    relay.write(call(id, id <= 100 ? "" : "a".repeat(4 * 1024 * 1024)));

  // The transport tells the relay that it still works before it stops to read.
  expect(String((await once(relay, "data"))[0])).toBe("\x04");
  expect(started).toHaveLength(100);
  expect(relay.writableLength).toBeGreaterThan(16 * 1024 * 1024);

  isReleased = true;
  const answers = readAnswers(relay, 125);
  for (const id of started.slice()) void transport.send(answer(id));
  expect((await answers).toSorted((first, second) => first - second)).toEqual(
    Array.from({ length: 125 }, (_, index) => index + 1),
  );
  expect(relay.writableLength).toBe(0);
});

test("starts no more calls for a relay that does not read its answers", async () => {
  let started = 0;
  const { relay, pinged } = await startTransport((id, transport) => {
    started += 1;
    void transport.send(answer(id, "x".repeat(200_000)));
  });
  for (let id = 1; id <= 200; id += 1) relay.write(call(id));
  relay.write(`${JSON.stringify({ jsonrpc: "2.0", id: 201, method: "ping" })}\n`);
  // The transport has read all calls when it handles the ping.
  await pinged;
  await nextTurn();
  expect(started).toBeLessThan(200);

  expect(await readAnswers(relay, 200)).toHaveLength(200);
  expect(started).toBe(200);
});

test("closes the connection at a message above the limit", async () => {
  const limit = 64 * 1024 * 1024;
  const ping = Buffer.from('{"jsonrpc":"2.0","id":1,"method":"ping"}');
  const { relay, transport, pinged } = await startTransport(() => undefined);
  const closed = Promise.withResolvers<void>();
  transport.onclose = closed.resolve;
  relay.write(Buffer.concat([ping, Buffer.alloc(limit - ping.length, " "), Buffer.from("\n")]));
  await pinged;
  relay.write(Buffer.concat([ping, Buffer.alloc(limit + 1 - ping.length, " ")]));
  await closed.promise;
});
