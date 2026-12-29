import { expect, onTestFinished, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { createSqliteRunnerStoreManager } from "../../../adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { openRunnerRegistration } from "./runner-registration";

const run = Effect.runPromise;

test("an unavailable credential store keeps the one-use token for the next attempt", async () => {
  const root = await mkdtemp(join(tmpdir(), "odt-registration-access-"));
  const store = createSqliteRunnerStoreManager({ configRoot: root });
  onTestFinished(async () => {
    await run(store.dispose());
    await rm(root, { recursive: true, force: true });
  });
  const serverId = crypto.randomUUID();
  const token = Buffer.alloc(32, 1).toString("base64url");
  const credential = Buffer.alloc(32, 2).toString("base64url");
  const redeemed: string[] = [];
  let available = false;
  let saved: string | null = null;
  const register = () =>
    run(
      Effect.scoped(
        openRunnerRegistration(
          root,
          store,
          "1.0.0",
          {
            endpoint: (serverUrl) => Effect.succeed({ serverUrl, allowHttp: false }),
            discover: () => Effect.succeed(serverId),
            redeem: (_endpoint, used, { runnerId }) =>
              Effect.sync(() => {
                redeemed.push(used);
                return { serverId, runnerId, credential };
              }),
            connect: () => Effect.die("Registration opens no link."),
          },
          {
            server: "https://server.example",
            token,
            openPersistence: async () => ({
              load: async () => {
                if (!available) throw new Error("The Secret Service does not answer.");
                return saved;
              },
              save: async (value) => {
                saved = value;
              },
              delete: async () => false,
            }),
          },
        ),
      ),
    );

  await expect(register()).rejects.toThrow("The Secret Service does not answer.");
  expect(redeemed).toEqual([]);
  available = true;
  expect((await register()).credential).toBe(credential);
  expect(redeemed).toEqual([token]);
});
