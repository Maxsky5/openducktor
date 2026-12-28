import { createServer as createHttpServer } from "node:http";
import path from "node:path";
import { listenOnTcpPort } from "@openducktor/remote-host/listen-on-tcp-port";
import { Effect } from "effect";
import { createServer } from "vite";
import {
  type ElectronOperationError,
  type ElectronOperationErrorAggregate,
  electronOperationFailure,
  toElectronOperationError,
} from "../effect/electron-errors";

const RENDERER_DEV_HOST = "127.0.0.1";

export type ElectronDevRendererWatcher = {
  add(paths: string | readonly string[]): ElectronDevRendererWatcher;
  on(
    event: "add" | "change" | "unlink",
    listener: (filePath: string) => void,
  ): ElectronDevRendererWatcher;
};

type ElectronDevRendererServerHandle = {
  /** Closes Vite. */
  close(): Promise<void>;
  /** The HTTP server that serves the Vite middlewares. The dev script owns it, not Vite. */
  httpServer: {
    closeAllConnections(): void;
    close(callback: (error?: Error) => void): void;
  };
};

export type ElectronRendererDevServer = {
  close(): Effect.Effect<void, ElectronOperationError>;
  readonly url: string;
  readonly watcher: ElectronDevRendererWatcher;
};

export const closeRendererServerEffect = (
  server: ElectronDevRendererServerHandle,
): Effect.Effect<void, ElectronOperationError> =>
  Effect.tryPromise({
    try: async () => {
      // Stop listening first, then end open connections, so the close does not wait for a
      // keep-alive socket. Bun also stops listening in closeAllConnections, so this order works in
      // Node and Bun.
      const httpServerClosed = new Promise<void>((resolve, reject) => {
        server.httpServer.close((error) => (error ? reject(error) : resolve()));
      });
      server.httpServer.closeAllConnections();
      await Promise.all([server.close(), httpServerClosed]);
    },
    catch: electronOperationFailure("electron.dev.close-renderer-server"),
  });

export const createElectronRendererDevServerEffect = ({
  packageRoot,
  port,
}: {
  packageRoot: string;
  port: number;
}): Effect.Effect<ElectronRendererDevServer, ElectronOperationErrorAggregate> =>
  Effect.tryPromise({
    try: async () => {
      // The dev script owns the HTTP server and runs Vite in middleware mode. A Vite server with
      // its own HTTP server installs SIGTERM and stdin handlers that exit the process before
      // Electron stops the host runtimes.
      const httpServer = createHttpServer();
      const server = await createServer({
        root: packageRoot,
        configFile: path.join(packageRoot, "vite.config.ts"),
        server: { middlewareMode: true, ws: { server: httpServer } },
      });
      httpServer.on("request", server.middlewares);
      let url: string;
      try {
        const listeningPort = await listenOnTcpPort(httpServer, port, RENDERER_DEV_HOST);
        url = `http://${RENDERER_DEV_HOST}:${listeningPort}`;
      } catch (cause) {
        await server.close();
        throw cause;
      }
      const handle = { close: () => server.close(), httpServer };
      return {
        close: () => closeRendererServerEffect(handle),
        url,
        watcher: server.watcher,
      };
    },
    catch: (cause) =>
      toElectronOperationError(cause, "electron.dev.create-renderer-server", { port }),
  });
