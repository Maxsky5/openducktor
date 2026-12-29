import { createConnection, createServer } from "node:net";
import { lstat, unlink } from "node:fs/promises";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { TryGuard } from "../../ports/operation-guard-port";
import { localEndpointDirectory, localKey, socketPath } from "./local-endpoint";

type Release = () => Promise<void>;

/** Waiters receive EOF after the holder releases the socket, including on process exit. */
const bind = (path: string) =>
  new Promise<Release | null>((resolve, reject) => {
    const waiters = new Set<import("node:net").Socket>();
    const server = createServer((socket) => {
      waiters.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => waiters.delete(socket));
    });
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE" || error.code === "EEXIST") resolve(null);
      else reject(error);
    });
    server.listen({ path, exclusive: true }, () =>
      resolve(
        () =>
          new Promise<void>((closed) => {
            server.close(() => closed());
            for (const socket of waiters) socket.end();
          }),
      ),
    );
  });

const occupied = (path: string, wait: boolean) =>
  new Promise<"busy" | "released" | "stale">((resolve, reject) => {
    const socket = createConnection(path, () => {
      if (!wait) {
        resolve("busy");
        socket.destroy();
      }
    });
    socket.on("end", () => resolve("released"));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNRESET") resolve("released");
      else if (error.code === "ECONNREFUSED" && process.platform !== "win32") resolve("stale");
      else reject(error);
    });
  });

const removeStaleSocket = async (path: string) => {
  try {
    // Unix keeps a socket inode on process exit. Remove only an unchanged, unbound socket.
    const stale = await lstat(path, { bigint: true });
    if (!stale.isSocket()) throw new Error("The operation guard path is not a socket.");
    if (
      (await occupied(path, false)) === "stale" &&
      (await lstat(path, { bigint: true })).ino === stale.ino
    )
      await unlink(path);
  } catch (cause) {
    // Another process may already have removed the stale socket. Compete for the next bind.
    if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT")) throw cause;
  }
};

const guardName = (key: readonly string[]) => "guard-" + localKey(JSON.stringify(key));

export const isOperationGuardHeld = (root: string, key: readonly string[]) =>
  Effect.tryPromise({
    try: async () => {
      const path = socketPath(await localEndpointDirectory(root), guardName(key));
      return (await occupied(path, false)) === "busy";
    },
    catch: (cause) =>
      new HostOperationError({
        operation: "host.operationGuard",
        message: "Cannot check the operation across local hosts. Check the local socket directory.",
        cause,
      }),
  });

const acquire = async (
  root: string,
  key: readonly string[],
  wait: boolean,
): Promise<Release | null> => {
  const name = guardName(key);
  const path = socketPath(await localEndpointDirectory(root), name);
  for (;;) {
    const release = await bind(path);
    if (release) return release;
    const state = await occupied(path, wait);
    if (state === "busy") return null;
    if (state === "stale") {
      // Two cleaners could both pass the inode check, then one could unlink a new holder.
      // The short cleanup guard has the same process-exit behavior as the guard it protects.
      const releaseCleanup = await acquire(root, ["cleanup", name], wait);
      if (!releaseCleanup) return null;
      try {
        await removeStaleSocket(path);
      } finally {
        await releaseCleanup();
      }
    } else if (!wait) return null;
  }
};

export const lockAccount = async (root: string, account: string): Promise<Release> => {
  const release = await acquire(root, ["credentials", account], true);
  if (!release) throw new Error("Cannot lock the credential store.");
  return release;
};

export const createOperationGuard =
  (root: string): TryGuard =>
  (key) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        try: () => acquire(root, key, false),
        catch: (cause) =>
          new HostOperationError({
            operation: "host.operationGuard",
            message:
              "Cannot reserve this operation across local hosts. Check the local socket directory.",
            cause,
          }),
      }),
      (release) => (release ? Effect.promise(release) : Effect.void),
    ).pipe(Effect.map((server) => server !== null));
