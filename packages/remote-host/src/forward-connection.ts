import { Duplex } from "node:stream";
import { WebSocket } from "ws";
import { Effect } from "effect";
import {
  REMOTE_SOCKET_AUTHORIZATION_PREFIX,
  REMOTE_SOCKET_CONNECTION_PREFIX,
  RUNNER_STREAM_PROTOCOL,
  STREAM_CHUNK_BYTES,
  createRunnerStreamClient,
  type PortForwardAccess,
  type ClientStreamResource,
} from "@openducktor/contracts";
import type { EffectNodeHostCommandRouter } from "@openducktor/host";

export type LocalExchange = EffectNodeHostCommandRouter["streamRunner"];
type Port = Extract<ClientStreamResource, { purpose: "port" }>;

/** A Node HTTP connection whose only transport is the selected runner stream. */
export function portConnection(
  runnerId: string,
  resource: Port,
  access: PortForwardAccess | null,
  local: LocalExchange,
) {
  const lifetime = new AbortController();
  let write: ((chunk: Buffer) => Promise<void>) | undefined;
  let readMore: (() => void) | undefined;
  const attached = Promise.withResolvers<void>();
  const tunnel = new Duplex({
    read() {
      readMore?.();
    },
    write(chunk: Buffer, _encoding, done) {
      void attached.promise
        .then(() => {
          lifetime.signal.throwIfAborted();
          if (!write) throw new Error("The runner port is closed.");
          return write(chunk);
        })
        .then(() => done(), done);
    },
    destroy(error, done) {
      lifetime.abort();
      readMore?.();
      attached.resolve();
      done(error);
    },
  });
  const fail = () => {
    tunnel.destroy(new Error("Cannot connect to the runner port."));
  };
  if (!access) {
    const exchange = local(runnerId, resource, async (stream) => {
      let pending: Promise<void> | undefined;
      write = (chunk) => {
        pending = stream.write(chunk);
        return pending;
      };
      attached.resolve();
      for (let bytes = await stream.read(); bytes; bytes = await stream.read()) {
        if (!tunnel.push(bytes))
          await new Promise<void>((resolve) => {
            readMore = resolve;
          });
      }
      write = undefined;
      tunnel.push(null);
      await pending;
    });
    void Effect.runPromise(exchange, { signal: lifetime.signal }).catch(fail);
  } else {
    const stream = createRunnerStreamClient(lifetime.signal);
    const url = new URL(access.endpoint.replace(/\/$/, "") + "/runner-stream");
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(
      url,
      [
        RUNNER_STREAM_PROTOCOL,
        REMOTE_SOCKET_CONNECTION_PREFIX + access.connectionId,
        REMOTE_SOCKET_AUTHORIZATION_PREFIX + access.connectionToken,
      ],
      { maxPayload: STREAM_CHUNK_BYTES + 4096 },
    );
    lifetime.signal.addEventListener("abort", () => socket.terminate(), { once: true });
    socket.on("error", fail);
    socket.once("open", () => socket.send(stream.open(runnerId, resource)));
    let ended = false;
    socket.once("close", () => {
      if (!ended) fail();
    });
    write = async (chunk) => stream.write(chunk, (bytes) => socket.send(bytes));
    socket.on("message", (raw) => {
      try {
        if (!Buffer.isBuffer(raw)) return fail();
        const frame = stream.receive(raw);
        switch (frame.type) {
          case "credit":
            attached.resolve();
            break;
          case "data":
            if (!tunnel.push(frame.body)) {
              socket.pause();
              readMore = () => socket.resume();
            }
            break;
          case "end":
            ended = true;
            tunnel.push(null);
            break;
        }
      } catch (cause) {
        tunnel.destroy(cause instanceof Error ? cause : new Error("Invalid runner stream."));
      }
    });
  }
  return tunnel;
}
