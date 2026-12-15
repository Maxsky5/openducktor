import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { WebSocket } from "ws";
import { type NodeServerSocket, startNodeFetchServer } from "./node-fetch-server";

describe("startNodeFetchServer", () => {
  test("does not report send failures of a peer that went away", async () => {
    const errors: unknown[] = [];
    let open: (socket: NodeServerSocket<null>) => void = () => {};
    const opened = new Promise<NodeServerSocket<null>>((resolve) => {
      open = resolve;
    });
    let close: () => void = () => {};
    const closed = new Promise<void>((resolve) => {
      close = resolve;
    });
    const server = await startNodeFetchServer<null>({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (_request, requestServer) =>
        requestServer.upgrade({ data: null }) ? undefined : new Response(null, { status: 400 }),
      websocket: {
        perMessageDeflate: true,
        maxPayloadLength: 1024 * 1024,
        open,
        message: () => {},
        drain: () => {},
        close: () => close(),
      },
      onError: (cause) => errors.push(cause),
    });
    try {
      const client = new WebSocket(`ws://127.0.0.1:${server.port}/`, { perMessageDeflate: true });
      await new Promise((resolve) => client.once("open", resolve));
      const socket = await opened;
      client.terminate();
      // Compressed and plain frames that are in flight when the peer leaves fail to send.
      for (let index = 0; index < 64; index += 1) {
        socket.send(randomBytes(64 * 1024), index % 2 === 0);
      }
      await closed;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(errors).toEqual([]);
    } finally {
      await server.stop(true);
    }
  });
});
