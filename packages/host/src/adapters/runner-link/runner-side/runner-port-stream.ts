import { loopbackTarget, type ClientStreamResource } from "@openducktor/contracts";
import { createConnection } from "node:net";
import { once } from "node:events";
import type { RunnerStream } from "../../../ports/runner-stream-port";
import { HostValidationError } from "../../../effect/host-errors";

export async function servePortStream(
  resource: Extract<ClientStreamResource, { purpose: "port" }>,
  stream: RunnerStream,
  signal: AbortSignal,
) {
  const host = loopbackTarget(resource.host);
  if (!host)
    throw new HostValidationError({ message: "A forwarded port must use a loopback address." });
  // Node dev servers can bind localhost on either IP family. Keep both candidates on loopback.
  const socket = createConnection({
    host: host === "127.0.0.1" && /(^|\.)localhost\.?$/i.test(resource.host) ? "localhost" : host,
    port: resource.port,
    signal,
    autoSelectFamily: true,
    lookup: (_name, options, resolve) => {
      if (options.all)
        resolve(null, [
          { address: "127.0.0.1", family: 4 },
          { address: "::1", family: 6 },
        ]);
      else resolve(null, host, 4);
    },
  });
  try {
    await once(socket, "connect");
    const receive = async () => {
      for await (const chunk of socket) await stream.write(chunk);
    };
    const send = async () => {
      for (let chunk = await stream.read(); chunk; chunk = await stream.read()) {
        if (!socket.write(chunk)) await once(socket, "drain", { signal });
      }
      socket.end();
    };
    await Promise.race([receive(), send()]);
  } finally {
    socket.destroy();
  }
}
