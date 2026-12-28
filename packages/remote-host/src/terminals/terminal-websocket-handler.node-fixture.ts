import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import {
  decodeTerminalProtocolFrame,
  encodeTerminalProtocolFrame,
  TERMINAL_PROTOCOL_VERSION,
  type TerminalServerMessage,
} from "@openducktor/contracts";
import { createTerminalClientSession, type TerminalService } from "@openducktor/host";
import { Effect } from "effect";
import { WebSocket } from "ws";
import { TEST_RUNNER_ID } from "../../../host/src/test-support/runner-id";
import { hostWebSocketHandler, type HostWebSocketData } from "../host-websocket-handler";
import { startNodeFetchServer } from "../node-fetch-server";
import { createSocketData } from "./terminal-websocket-handler";

type Sink = Parameters<TerminalService["attach"]>[0]["sink"];
type ClientOptions = ConstructorParameters<typeof WebSocket>[2];

const terminal = { version: TERMINAL_PROTOCOL_VERSION, runnerId: TEST_RUNNER_ID, terminalId: "t" };
const unexpected = () => Effect.die(new Error("Unexpected terminal service operation."));

/** Opens a terminal socket on a real listener and attaches one terminal to `attached`. */
const openTerminal = async (
  attached: (sink: Sink, client: WebSocket) => void,
  options: ClientOptions,
) => {
  let detached = 0;
  const terminalService: Parameters<typeof createTerminalClientSession>[0]["terminalService"] = {
    acknowledge: unexpected,
    attach: ({ sink }) => Effect.sync(() => attached(sink, client)),
    detach: () => Effect.sync(() => void (detached += 1)),
    resize: unexpected,
    write: unexpected,
    observeActivity: unexpected,
    observeList: unexpected,
  };
  const failures: unknown[] = [];
  const server = await startNodeFetchServer<HostWebSocketData>({
    hostname: "127.0.0.1",
    port: 0,
    websocket: hostWebSocketHandler,
    onError: (cause) => failures.push(cause),
    fetch: (_request, current) => {
      const data = createSocketData({
        connectionId: "connection-1",
        openTerminalSession: (send) =>
          createTerminalClientSession({ clientId: "browser:connection-1", terminalService, send }),
        logger: { error: () => Effect.void, info: () => Effect.void, success: () => Effect.void },
        onBackgroundFailure: (cause) => failures.push(cause),
      });
      return current.upgrade({ data }) ? undefined : new Response("No upgrade", { status: 400 });
    },
  });
  const client = new WebSocket(`ws://127.0.0.1:${server.port}/terminal`, options);
  const raw: Buffer[] = [];
  client.once("upgrade", ({ socket }) => socket.on("data", (chunk: Buffer) => raw.push(chunk)));
  const frames: Buffer[] = [];
  client.on("message", (data: Buffer) => frames.push(data));
  await once(client, "open");
  client.send(
    encodeTerminalProtocolFrame({
      message: { ...terminal, type: "attach", lastConsumedSequence: null },
      payload: new Uint8Array(),
    }),
  );
  const receive = async (count: number): Promise<Buffer[]> => {
    while (frames.length < count) await once(client, "message");
    return frames;
  };
  return {
    client,
    failures,
    raw,
    receive,
    server,
    detached: () => detached,
  };
};

/** Frames of 200 bytes and of 64 KiB in turns, first as a replay and then as live output. */
const outputs = Array.from({ length: 40 }, (_, index) => {
  const line = `\u001b[32mbuilt\u001b[0m packages/host/src/module-${index}.ts\r\n`;
  return Buffer.from(line.repeat(2000)).subarray(0, index % 2 === 0 ? 200 : 64 * 1024);
});
const isReplay = (index: number): boolean => index < outputs.length / 2;
const sendOutputs = (sink: Sink): void => {
  let sequence = 0;
  for (const [index, payload] of outputs.entries()) {
    const message: TerminalServerMessage = {
      ...terminal,
      type: "output",
      sequenceStart: sequence,
      sequenceEnd: sequence + payload.byteLength,
      replay: isReplay(index),
    };
    sequence += payload.byteLength;
    sink(message, payload);
  }
};
/** Reads the compression bit (RSV1) of each binary frame that the server sent. */
const readCompressed = (bytes: Buffer): boolean[] => {
  const compressed: boolean[] = [];
  let at = 0;
  while (at < bytes.byteLength) {
    const first = bytes.readUInt8(at);
    const short = bytes.readUInt8(at + 1);
    let header = 2;
    let length = short;
    if (short === 126) {
      header = 4;
      length = bytes.readUInt16BE(at + 2);
    } else if (short === 127) {
      header = 10;
      length = Number(bytes.readBigUInt64BE(at + 2));
    }
    if ((first & 0x0f) === 2) compressed.push((first & 0x40) !== 0);
    at += header + length;
  }
  return compressed;
};

for (const [name, perMessageDeflate] of [
  ["a client with a shared compression context", true],
  ["a client that resets the context for each frame", { serverNoContextTakeover: true }],
  ["a client without compression", false],
] as const) {
  test(`compresses only large replayed output and keeps all output in order for ${name}`, async () => {
    const { client, failures, raw, receive, server } = await openTerminal(sendOutputs, {
      perMessageDeflate,
    });
    try {
      const received = await receive(outputs.length);
      const payloads = received.map((frame) =>
        Buffer.from(decodeTerminalProtocolFrame(new Uint8Array(frame)).payload),
      );
      assert.deepEqual(payloads, outputs);
      assert.deepEqual(
        readCompressed(Buffer.concat(raw)),
        outputs.map(
          (payload, index) =>
            perMessageDeflate !== false && isReplay(index) && payload.byteLength >= 1024,
        ),
      );
      assert.deepEqual(failures, []);
    } finally {
      client.terminate();
      await server.stop(true);
    }
  });
}

test("compresses the restored screen of an attach, but not of a view that is already open", async () => {
  const screen = Buffer.from("\u001b[32mbuilt\u001b[0m\r\n".repeat(4000));
  const { client, failures, raw, receive, server } = await openTerminal(
    (sink) => {
      sink(
        {
          ...terminal,
          type: "snapshot",
          earliestRetainedSequence: 100,
          snapshotSequenceEnd: 5000,
          lifecycle: "running",
          title: "/repo",
          complete: false,
        },
        new Uint8Array(),
      );
      for (const sequenceEnd of [5000, 6000])
        sink(
          {
            ...terminal,
            type: "screen_restore",
            sequenceEnd,
            columns: 80,
            rows: 24,
            precedingJoinState: 0,
          },
          screen,
        );
    },
    { perMessageDeflate: true },
  );
  try {
    const [, ...restores] = await receive(3);
    for (const frame of restores)
      assert.deepEqual(
        Buffer.from(decodeTerminalProtocolFrame(new Uint8Array(frame)).payload),
        screen,
      );
    assert.deepEqual(readCompressed(Buffer.concat(raw)), [false, true, false]);
    assert.deepEqual(failures, []);
  } finally {
    client.terminate();
    await server.stop(true);
  }
});

for (const end of ["close", "terminate"] as const) {
  test(`detaches after a client ${end} while a frame is compressed`, async () => {
    const { client, failures, server, detached } = await openTerminal(
      (sink, attachedClient) => {
        sendOutputs(sink);
        attachedClient[end]();
      },
      { perMessageDeflate: true },
    );
    try {
      await once(client, "close");
      while (detached() === 0) await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(failures, []);
    } finally {
      await server.stop(true);
    }
  });
}
