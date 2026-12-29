import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Effect } from "effect";
import { localEndpointDirectory, localKey, socketPath } from "./local-endpoint";
import { createLocalServer, runServerOwnerCommand } from "./local-server";
import { lockAccount } from "./operation-guard";

const useLocalDirectory = async (testBody: (root: string, directory: string) => Promise<void>) => {
  const root = await mkdtemp(join(tmpdir(), "odt-local-"));
  const directory = await localEndpointDirectory(root);
  try {
    await testBody(root, directory);
  } finally {
    await rm(directory, { force: true, recursive: true });
    await rm(root, { force: true, recursive: true });
  }
};

test("a dropped or oversized request does not stop the local server", () =>
  useLocalDirectory(async (root, directory) => {
    const id = randomUUID();
    const server = createLocalServer(root, id, Effect.die);
    let commands = 0;
    await Effect.runPromise(
      server.start({
        change: () => Effect.void,
        command: () =>
          Effect.sync(() => {
            commands++;
            return { type: "done" as const };
          }),
      }),
    );
    try {
      for (const data of ["", "x".repeat(17 * 1024)]) {
        await new Promise<void>((resolve, reject) => {
          const client = createConnection(socketPath(directory, "server-" + id), () => {
            if (data) client.write(data);
            else client.destroy();
          });
          client.on("error", (error: NodeJS.ErrnoException) => {
            if (error.code !== "ECONNRESET") reject(error);
          });
          client.on("close", () => resolve());
          client.resume();
        });
      }
      const result = await Effect.runPromise(
        runServerOwnerCommand(root, { type: "stop-pairing" }, id),
      );
      expect(result).toEqual({ type: "done" });
      expect(commands).toBe(1);
    } finally {
      await Effect.runPromise(server.stop());
    }
  }));

test("revokes a registration token if the CLI has disconnected before issuance", () =>
  useLocalDirectory(async (root, directory) => {
    const id = randomUUID();
    const server = createLocalServer(root, id, Effect.die);
    const tokenId = randomUUID();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const revoked = Promise.withResolvers<string>();
    await Effect.runPromise(
      server.start({
        change: () => Effect.void,
        command: (request) =>
          Effect.gen(function* () {
            if (request.type === "token-revoke") {
              revoked.resolve(request.tokenId);
              return { type: "done" } as const;
            }
            if (request.type === "stop-pairing") return { type: "done" } as const;
            started.resolve();
            yield* Effect.promise(() => finish.promise);
            return {
              type: "issued",
              issued: {
                tokenId,
                token: "x".repeat(43),
                expiresAtMs: 100,
                serverUrl: "https://example.test",
              },
            } as const;
          }),
      }),
    );
    const client = createConnection(socketPath(directory, "server-" + id));
    try {
      client.write(JSON.stringify({ type: "token-create" }) + "\n");
      await started.promise;
      client.destroy();
      // The server handles the disconnect before a command of a later connection.
      await Effect.runPromise(runServerOwnerCommand(root, { type: "stop-pairing" }, id));
      finish.resolve();
      expect(await revoked.promise).toBe(tokenId);
    } finally {
      finish.resolve();
      client.destroy();
      await Effect.runPromise(server.stop());
    }
  }));

test.skipIf(process.platform === "win32")(
  "concurrent account writes recover a guard left by an exited process",
  () =>
    useLocalDirectory(async (root, directory) => {
      const key = localKey(JSON.stringify(["credentials", "account"]));
      const path = socketPath(directory, "guard-" + key);
      execFileSync("node", [
        "-e",
        'require("node:net").createServer().listen(process.argv[1],()=>process.exit(0))',
        path,
      ]);
      let active = 0;
      let peak = 0;
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, async () => {
          const release = await lockAccount(root, "account");
          peak = Math.max(peak, ++active);
          await new Promise<void>((resolve) => setImmediate(resolve));
          active--;
          await release();
        }),
      );
      expect(results.filter((result) => result.status === "rejected")).toEqual([]);
      expect(peak).toBe(1);
    }),
);

test("an operator command names a config directory that does not exist", async () => {
  const root = join(tmpdir(), `odt-missing-${randomUUID()}`);
  const result = await Effect.runPromise(
    Effect.result(runServerOwnerCommand(root, { type: "pair" })),
  );
  if (result._tag === "Success") throw new Error("A missing directory has no server.");
  expect(result.failure.message).toBe(
    `The config directory ${root} does not exist. Check --config-dir.`,
  );
});
