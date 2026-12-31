import {
  encodeHostChannelBytesFrame,
  encodeHostChannelFrame,
  splitHostChannelFrame,
  streamSocketClientFrameSchema,
  STREAM_CHUNK_BYTES,
  type StreamSocketServerFrame,
  type HostChannelError,
} from "@openducktor/contracts";
import { hostCommandFailure, type EffectNodeHostCommandRouter } from "@openducktor/host";
import { Effect } from "effect";
import type { NodeServerSocket } from "./node-fetch-server";

type StreamRunner = EffectNodeHostCommandRouter["streamRunner"];
export type ClientStreamSocketData = {
  kind: "client_stream";
  streamRunner: StreamRunner;
  admission?: AbortSignal;
  session?: ReturnType<typeof openClientStream>;
};

export function openClientStream(socket: NodeServerSocket<ClientStreamSocketData>) {
  const { streamRunner, admission } = socket.data;
  const controller = new AbortController();
  const signal = controller.signal;
  let started = false;
  let ending = false;
  let credit = 0;
  let drain: (() => void) | undefined;
  let write: ((bytes: Uint8Array) => Promise<void>) | undefined;
  let pending = Promise.resolve();
  function send(header: StreamSocketServerFrame, body?: Uint8Array) {
    const result = socket.send(
      body ? encodeHostChannelBytesFrame(header, body) : encodeHostChannelFrame(header),
    );
    if (!result) close();
    return result;
  }
  function close() {
    admission?.removeEventListener("abort", revoke);
    controller.abort();
    drain?.();
  }
  function fail(error: HostChannelError) {
    if (signal.aborted) return;
    send({ type: "failed", error });
    close();
    socket.close(1008, "Runner stream ended");
  }
  function refuse(message: string, code: "invalid_protocol" | "connection_expired") {
    fail({
      kind: "refused",
      failure: { code, message, nextAction: "Check the runner connection and reopen the page." },
    });
  }
  const revoke = () => refuse("The server ended access. Connect again.", "connection_expired");
  const exchangeFailed = (cause: unknown) => fail(hostCommandFailure(cause).error);
  if (admission?.aborted) revoke();
  else admission?.addEventListener("abort", revoke, { once: true });
  function grant(bytes: number) {
    if (signal.aborted || ending) return;
    credit += bytes;
    send({ type: "credit", bytes });
  }
  function message(frame: string | Buffer) {
    if (signal.aborted || ending) return;
    try {
      if (!Buffer.isBuffer(frame) || frame.length > STREAM_CHUNK_BYTES + 1024) throw new Error();
      const { header, body } = splitHostChannelFrame(frame);
      const request = streamSocketClientFrameSchema.parse(JSON.parse(header));
      if (request.type === "data") {
        const push = write;
        if (!push || !body?.length || body.length > credit) throw new Error();
        credit -= body.length;
        pending = pending
          .then(async () => {
            if (signal.aborted) return;
            await push(body);
            grant(body.length);
          })
          .catch(exchangeFailed);
        return;
      }
      if (started || body !== null) throw new Error();
      started = true;
      const exchange = streamRunner(request.runnerId, request.resource, async (stream, abort) => {
        write = stream.write;
        grant(STREAM_CHUNK_BYTES);
        while (!abort.aborted) {
          const bytes = await stream.read();
          if (abort.aborted) return;
          if (!bytes) {
            ending = true;
            await pending;
            return;
          }
          if (send({ type: "data" }, bytes) < 0)
            await new Promise<void>((resolve) => {
              drain = resolve;
            });
        }
      });
      void Effect.runPromise(exchange, { signal }).then(() => {
        if (signal.aborted) return;
        send({ type: "end" });
        close();
        socket.close(1000, "Stream ended");
      }, exchangeFailed);
    } catch {
      refuse("Invalid runner stream frame or byte count.", "invalid_protocol");
    }
  }
  return {
    message,
    close,
    drain: () => {
      drain?.();
      drain = undefined;
    },
  };
}
