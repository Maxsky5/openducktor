import type { Server } from "node:net";
import { z } from "zod";

const tcpAddressSchema = z.object({ port: z.number() });

/**
 * Starts the server and returns its TCP port. A caller that keeps the server open must add its own
 * `error` listener, because a later server error without one stops the process.
 */
export const listenOnTcpPort = (server: Server, port: number, hostname: string): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, hostname, () => {
      server.off("error", reject);
      const address = tcpAddressSchema.safeParse(server.address());
      if (!address.success) {
        reject(new Error(`The server on ${hostname} has no TCP port.`));
        return;
      }
      resolve(address.data.port);
    });
  });
