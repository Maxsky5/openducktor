import type { CommittedChange } from "../../ports/server-instance-port";
import { createConnection, createServer, type Socket } from "node:net";
import { Effect } from "effect";
import { z } from "zod";
import {
  isPathNotFoundError,
  toHostOperationError,
  type HostOperationErrorAggregate,
} from "../../effect/host-errors";
import { localEndpointDirectory, localSockets, socketPath } from "./local-endpoint";
import {
  type LocalRequest,
  localRequestSchema,
  type LocalReply,
  localReplySchema,
  type ServerOwnerCommand,
} from "./server-requests";

const serverPrefix = "server-";
const maxMessage = 16 * 1024;
const readMessage = (socket: Socket, timeoutMs = 5000) =>
  new Promise<unknown>((resolve, reject) => {
    let message = "";
    socket.setTimeout(timeoutMs, () =>
      socket.destroy(new Error("Local server did not reply. Check its status.")),
    );
    socket.setEncoding("utf8");
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("The local server connection closed.")));
    const receive = (chunk: string) => {
      message += chunk;
      if (message.length > maxMessage)
        return socket.destroy(new Error("Invalid local server message size."));
      if (!message.includes("\n")) return;
      socket.setTimeout(0);
      socket.off("data", receive);
      try {
        resolve(JSON.parse(message));
      } catch {
        reject(new Error("Invalid local server message."));
      }
    };
    socket.on("data", receive);
  });

const instances = async (directory: string) =>
  (await localSockets(directory))
    .filter((name) => name.startsWith(serverPrefix))
    .map((name) => name.slice(serverPrefix.length))
    .filter((id) => z.uuid().safeParse(id).success);
const send = async (directory: string, id: string, request: LocalRequest) => {
  const socket = createConnection(socketPath(directory, serverPrefix + id));
  let connected = false;
  socket.once("connect", () => {
    connected = true;
    socket.write(JSON.stringify(request) + "\n");
  });
  try {
    // Issuance includes the token write and publication of the updated runner list.
    const reply = localReplySchema.parse(
      await readMessage(socket, request.type === "token-create" ? 30_000 : undefined),
    );
    if (reply.type === "error") throw new Error(reply.message);
    return reply;
  } catch (cause) {
    // A stopped process can leave its socket name. Once connected, a lost reply is uncertain.
    if (
      !connected &&
      cause instanceof Error &&
      "code" in cause &&
      (cause.code === "ENOENT" || cause.code === "ECONNREFUSED")
    )
      return null;
    throw cause;
  } finally {
    socket.destroy();
  }
};

export const runServerOwnerCommand = (
  root: string,
  command: ServerOwnerCommand,
  instanceId?: string,
) =>
  Effect.tryPromise({
    try: async () => {
      const request = localRequestSchema.parse(command);
      const directory = await localEndpointDirectory(root).catch((cause: unknown) => {
        if (!isPathNotFoundError(cause)) throw cause;
        throw new Error(`The config directory ${root} does not exist. Check --config-dir.`);
      });
      const candidates = instanceId ? [z.uuid().parse(instanceId)] : await instances(directory);
      const replies = await Promise.all(
        candidates.map((id) => send(directory, id, { type: "identify" })),
      );
      const active = candidates.filter((id, index) => {
        const reply = replies[index];
        return reply?.type === "identified" && reply.instanceId === id;
      });
      if (!active.length)
        throw new Error(
          "No running server for this config directory. Start the server or check --config-dir and --instance.",
        );
      if (active.length > 1)
        throw new Error(
          `Select the server with --instance <id>. Running servers are ${active.join(", ")}.`,
        );
      const reply = await send(directory, active[0]!, request);
      if (!reply) throw new Error("The selected server stopped. Check its status.");
      return reply;
    },
    catch: (cause) => toHostOperationError(cause, "server.operator"),
  });

type Handler = {
  change(change: CommittedChange): Effect.Effect<void, Error>;
  command(command: ServerOwnerCommand): Effect.Effect<LocalReply, Error>;
};

/** One local socket per process. It carries no work requests or runner credentials. */
export const createLocalServer = (
  root: string,
  instanceId: string,
  report: (error: HostOperationErrorAggregate) => Effect.Effect<void>,
) => {
  let directory: string;
  const sockets = new Set<Socket>();
  let handler: Handler;
  const respond = async (socket: Socket) => {
    const request = localRequestSchema.parse(await readMessage(socket));
    if (request.type === "identify") return { type: "identified", instanceId } as const;
    if (request.type === "change") {
      await Effect.runPromise(handler.change(request.change));
      return { type: "done" } as const;
    }
    const result = await Effect.runPromise(Effect.result(handler.command(request)));
    if (result._tag === "Failure")
      return { type: "error", message: result.failure.message } as const;
    return result.success;
  };
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
    const reply = (value: LocalReply) => {
      if (!socket.destroyed && !socket.writableEnded) {
        socket.end(JSON.stringify(value) + "\n");
      } else if (value.type === "issued") {
        // The CLI left before it could receive the only copy of the token.
        Effect.runFork(
          handler
            .command({ type: "token-revoke", tokenId: value.issued.tokenId })
            .pipe(
              Effect.catch((error) =>
                report(toHostOperationError(error, "server.revokeUndeliveredToken")),
              ),
            ),
        );
      }
    };
    void respond(socket).then(reply, () => {
      reply({ type: "error", message: "Local server request failed. Check the server logs." });
    });
  });
  const start = (handlers: Handler) =>
    Effect.tryPromise({
      try: async () => {
        handler = handlers;
        directory = await localEndpointDirectory(root);
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(
            { path: socketPath(directory, serverPrefix + instanceId), exclusive: true },
            () => {
              server.off("error", reject);
              server.on("error", (cause) =>
                Effect.runFork(report(toHostOperationError(cause, "server.ipc"))),
              );
              resolve();
            },
          );
        });
      },
      catch: (cause) => toHostOperationError(cause, "server.listenLocal"),
    });
  const stop = () =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          for (const socket of sockets) socket.destroy();
        }),
    );
  const notify = (change: CommittedChange) =>
    Effect.tryPromise({
      try: async () => {
        const peers = (await instances(directory)).filter((id) => id !== instanceId);
        await Promise.all(peers.map((id) => send(directory, id, { type: "change", change })));
      },
      catch: (cause) => toHostOperationError(cause, "server.notify"),
    }).pipe(Effect.catch(report));
  return { start, stop, notify };
};
