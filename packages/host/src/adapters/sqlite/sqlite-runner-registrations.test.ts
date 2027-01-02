import { TestClock } from "effect/testing";
import { test, expect, onTestFinished } from "bun:test";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { NO_PROJECT_WORKSPACE_ID } from "@openducktor/contracts";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { openHostDatabaseConnection } from "./sqlite-host-database-connection";
import {
  runnerRegistrationTokens,
  runnerCredentials,
  workspaces,
} from "./sqlite-host-settings-schema";
import { createSqliteRunnerRegistrations } from "./sqlite-runner-registrations";
import { createSqliteHostDatabaseManager } from "./sqlite-task-repository-context";

const run = Effect.runPromise;
const registration = () => ({
  runnerId: randomUUID(),
  serverId: randomUUID(),
  appVersion: "1.0",
  platform: "linux",
  displayName: "Build",
});
const url = "https://host.example/work";
const digest = (token: string) =>
  createHash("sha256").update(Buffer.from(token, "base64url")).digest("hex");

const setup = async () => {
  const configDir = await mkdtemp(join(tmpdir(), "odt-registration-"));
  const open = () =>
    createSqliteHostDatabaseManager({
      configDir,
      taskWorkflows: builtinTaskWorkflows,
      openConnection: (path) => openHostDatabaseConnection(path, true),
    });
  const manager = open();
  const sibling = open();
  onTestFinished(async () => {
    await run(manager.dispose());
    await run(sibling.dispose());
    await rm(configDir, { recursive: true, force: true });
  });
  const store = createSqliteRunnerRegistrations(manager.withHostDatabase);
  expect(await run(store.list())).toEqual([]);
  return {
    store,
    sibling: createSqliteRunnerRegistrations(sibling.withHostDatabase),
    database: manager.withHostDatabase,
  };
};

test("only one server instance redeems a token, with independent hashes for the two proofs", async () => {
  const { store, sibling, database } = await setup();
  const { token, tokenId, expiresAtMs } = await run(store.issueToken(url));
  expect(await run(sibling.listTokens())).toEqual([{ tokenId, expiresAtMs, targetRunnerId: null }]);
  const [row] = await run(
    database("test.tokens", (session) =>
      session.execute((db) => db.select().from(runnerRegistrationTokens), "test.tokens"),
    ),
  );
  expect(row?.tokenHash).toBe(digest(token));
  const results = await Promise.allSettled([
    run(store.redeem(token, registration())),
    run(sibling.redeem(token, registration())),
  ]);
  const successes = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  expect(successes).toHaveLength(1);
  const { credential, runnerId } = successes[0]!;
  expect(credential).not.toBe(token);
  expect(await run(store.listTokens())).toEqual([]);
  const [saved] = await run(
    database("test.credentials", (session) =>
      session.execute((db) => db.select().from(runnerCredentials), "test.credentials"),
    ),
  );
  expect(saved?.credentialHash).toBe(digest(credential));
  const authority = await run(sibling.authenticate(credential));
  expect(authority).toMatchObject({ runnerId, kind: "remote" });
  expect(JSON.stringify(authority)).not.toContain(digest(credential));
  await expect(run(store.authorize({ kind: "embedded", runnerId }))).rejects.toThrow("revoked");
  await expect(run(sibling.authenticate(token))).rejects.toThrow("proof");
  await expect(run(store.redeem(credential, registration()))).rejects.toThrow("proof");
});

test("each registered runner serves No project after its first use, until its revocation", async () => {
  const { store, database } = await setup();
  const register = async () => {
    const input = registration();
    const { token } = await run(store.issueToken(url));
    const { credential } = await run(store.redeem(token, input));
    return run(store.authenticate(credential));
  };
  const first = await register();
  const second = await register();
  const workspaceId = NO_PROJECT_WORKSPACE_ID;
  const bound = async (scope?: Parameters<typeof store.listBindings>[0]) =>
    (await run(store.listBindings(scope))).map(({ runnerId }) => runnerId);
  expect(await bound()).toEqual([]);

  await run(
    database("test.noProject", (session) =>
      session.execute(
        (db) =>
          db.insert(workspaces).values({
            workspaceId,
            workspaceName: "No project",
            branchPrefix: "odt",
            defaultTargetBranch: "main",
            closed: false,
          }),
        "test.noProject",
      ),
    ),
  );
  const both = [first.runnerId, second.runnerId].sort();
  expect(await bound()).toEqual(both);
  expect(await bound({ workspaceId })).toEqual(both);
  expect(await bound({ runnerId: first.runnerId })).toEqual([first.runnerId]);
  expect(await bound({ workspaceId: "repository" })).toEqual([]);
  await run(store.authorize(first, workspaceId));
  await expect(run(store.authorize(first, "repository"))).rejects.toThrow();

  await run(store.revoke(first.runnerId));
  expect(await bound()).toEqual([second.runnerId]);
  await expect(run(store.authorize(first, workspaceId))).rejects.toThrow("revoked");
});

test("recovery requires the original identity, preserves its name and cancels other recovery tokens", async () => {
  const { store, sibling } = await setup();
  const input = registration();
  const { runnerId } = input;
  const { token } = await run(store.issueToken(url));
  const { credential } = await run(store.redeem(token, input));
  const previous = await run(store.authenticate(credential));
  await run(sibling.rename(runnerId, "VPS"));
  await expect(run(store.issueToken(url, runnerId))).rejects.toThrow("revoked");
  await run(store.revoke(runnerId));
  await expect(run(sibling.authenticate(credential))).rejects.toThrow("proof");
  const general = await run(store.issueToken(url));
  await expect(run(store.redeem(general.token, input))).rejects.toThrow("already registered");
  await run(sibling.revokeToken(general.tokenId));
  await expect(run(store.redeem(general.token, registration()))).rejects.toThrow("proof");
  const first = await run(store.issueToken(url, runnerId));
  const second = await run(store.issueToken(url, runnerId));
  await expect(run(store.redeem(first.token, registration()))).rejects.toThrow("proof");
  const restored = await run(sibling.redeem(first.token, input));
  expect((await run(store.list()))[0]).toMatchObject({
    runnerId,
    displayName: "VPS",
    revokedAtMs: null,
  });
  expect(await run(store.listTokens())).toEqual([]);
  await expect(run(store.authorize(previous))).rejects.toThrow("revoked");
  await run(store.authorize(await run(sibling.authenticate(restored.credential))));
  await expect(run(store.redeem(second.token, input))).rejects.toThrow("proof");
});

test("a registration token expires after exactly 15 minutes", async () => {
  const { store } = await setup();
  await run(
    Effect.gen(function* () {
      const { token } = yield* store.issueToken(url);
      yield* TestClock.adjust("899999 millis");
      expect(yield* store.listTokens()).toHaveLength(1);
      yield* TestClock.adjust("1 millis");
      expect((yield* Effect.flip(store.redeem(token, registration()))).message).toContain(
        "expired",
      );
      expect(yield* store.listTokens()).toHaveLength(0);
    }).pipe(Effect.provide(TestClock.layer())),
  );
});
