import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MachineEdits } from "@openducktor/contracts";
import { Effect } from "effect";
import { createSqliteRuntimeProfileStore } from "./sqlite-runtime-profiles-store";
import { createSqliteRunnerSettings } from "./sqlite-runner-settings";
import { runnerWorkspaceOverrides, runtimeProfiles } from "./sqlite-runner-store-schema";
import { createRunnerStoreFixture } from "./sqlite-runner-store-test-support";
import { createSqliteWorkspaceCheckouts } from "./sqlite-workspace-checkouts";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
let fixture: Awaited<ReturnType<typeof createRunnerStoreFixture>>;

beforeEach(async () => {
  fixture = await createRunnerStoreFixture();
});
afterEach(async () => {
  await fixture.cleanup();
});

describe("runner settings", () => {
  test("reads the runner ID, the checkouts, and the default profile of each runtime kind", async () => {
    const settings = createSqliteRunnerSettings(fixture.store);
    await run(
      createSqliteWorkspaceCheckouts(fixture.store).create({
        workspaceId: "one",
        repoPath: "/repos/one",
        worktreeBasePath: "/worktrees",
      }),
    );
    await run(
      settings.commitSettings({
        checkouts: [],
        plan: {
          create: [
            {
              id: "codex-work",
              runtimeKind: "codex",
              name: "Work",
              disabledModels: [{ providerId: "p", modelIds: ["m1", "m2"] }],
              enabled: true,
              executablePath: "/bin/codex-work",
              loginFolder: null,
              arguments: [],
              environment: [],
              createdAt: 1,
            },
          ],
          update: [],
          remove: [],
        },
        defaults: { codex: { enabled: true, executablePath: "/bin/codex" } },
      }),
    );

    const profiles = createSqliteRuntimeProfileStore({ runnerStore: fixture.store });
    expect((await run(profiles.getById("codex-work")))?.disabledModels).toEqual([
      { providerId: "p", modelIds: ["m1", "m2"] },
    ]);
    expect((await run(profiles.getById("codex")))?.disabledModels).toBeUndefined();
    const values = await run(settings.readValues());
    expect(values.runnerId).toBe(await run(fixture.store.runnerId()));
    expect([...values.checkouts]).toEqual([
      ["one", { repoPath: "/repos/one", worktreeBasePath: "/worktrees" }],
    ]);
    // A named profile is not the machine setting of its runtime kind.
    expect([...values.runtimes]).toEqual([
      ["codex", { enabled: true, executablePath: "/bin/codex" }],
    ]);
  });

  test("an empty disabled model list has the same meaning for any JSON spacing", async () => {
    const settings = createSqliteRunnerSettings(fixture.store);
    await run(
      settings.commitSettings({
        checkouts: [],
        defaults: { claude: { enabled: true, executablePath: "/bin/claude" } },
      }),
    );
    await run(
      fixture.store.withRunnerStore("test", (session) =>
        session.execute(
          (db) => db.update(runtimeProfiles).set({ disabledModelsJson: "[ ]" }),
          "test",
        ),
      ),
    );
    const profiles = createSqliteRuntimeProfileStore({ runnerStore: fixture.store });
    expect(await run(profiles.getById("claude"))).not.toHaveProperty("disabledModels");
  });

  test("updates the default profile and keeps its name", async () => {
    const settings = createSqliteRunnerSettings(fixture.store);
    await run(
      settings.commitSettings({
        checkouts: [],
        defaults: { claude: { enabled: true, executablePath: "/bin/claude" } },
      }),
    );
    await run(
      settings.commitSettings({
        checkouts: [],
        defaults: {},
        plan: {
          create: [],
          update: [
            {
              id: "claude",
              runtimeKind: "claude",
              name: "Main login",
              enabled: true,
              executablePath: "/bin/claude",
              loginFolder: null,
              arguments: [],
              environment: [],
            },
          ],
          remove: [],
        },
      }),
    );
    await run(
      settings.commitSettings({
        checkouts: [],
        defaults: { claude: { enabled: false, executablePath: "/opt/claude" } },
      }),
    );

    expect([...(await run(settings.readValues())).runtimes]).toEqual([
      ["claude", { enabled: false, executablePath: "/opt/claude" }],
    ]);
    const profiles = createSqliteRuntimeProfileStore({ runnerStore: fixture.store });
    expect((await run(profiles.getById("claude")))?.name).toBe("Main login");
  });

  test("saves the checkouts in the commit", async () => {
    const settings = createSqliteRunnerSettings(fixture.store);
    const checkouts = createSqliteWorkspaceCheckouts(fixture.store);
    await run(
      checkouts.create({ workspaceId: "one", repoPath: "/repos/one", worktreeBasePath: null }),
    );
    await run(checkouts.updateTrust("one", { kind: "trust", commandsDigest: null }));

    const committed = await run(
      settings.commitSettings({
        defaults: { codex: { enabled: true, executablePath: "/bin/codex" } },
        checkouts: [{ workspaceId: "one", repoPath: "/repos/moved", worktreeBasePath: "/w" }],
      }),
    );

    expect(committed).toEqual({ moved: true });
    const values = await run(settings.readValues());
    expect([...values.checkouts]).toEqual([
      ["one", { repoPath: "/repos/moved", worktreeBasePath: "/w" }],
    ]);
    expect([...values.runtimes]).toEqual([
      ["codex", { enabled: true, executablePath: "/bin/codex" }],
    ]);
    // Trust belongs to the folder that the user reviewed.
    expect(await run(checkouts.readTrust("one"))).toBeNull();
  });

  test("keeps the trust of a checkout whose folder stays in the commit", async () => {
    const settings = createSqliteRunnerSettings(fixture.store);
    const checkouts = createSqliteWorkspaceCheckouts(fixture.store);
    const checkout = { workspaceId: "one", repoPath: "/repos/one", worktreeBasePath: "/w" };
    await run(checkouts.create({ ...checkout, worktreeBasePath: null }));
    await run(checkouts.updateTrust("one", { kind: "trust", commandsDigest: "a" }));

    const committed = await run(settings.commitSettings({ defaults: {}, checkouts: [checkout] }));

    expect(committed).toEqual({ moved: false });
    expect(await run(checkouts.read("one"))).toEqual(checkout);
    expect(await run(checkouts.readTrust("one"))).toEqual({
      repoPath: "/repos/one",
      commandsDigest: "a",
    });
  });
});

test("reviewed edits merge by key, clear inheritance and reject a stale checkout", async () => {
  const checkouts = createSqliteWorkspaceCheckouts(fixture.store);
  const settings = createSqliteRunnerSettings(fixture.store);
  const checkout = { workspaceId: "demo", repoPath: "/demo", worktreeBasePath: null };
  await run(checkouts.create(checkout));
  const reviewed = { ...checkout, expectedRepoPath: checkout.repoPath };
  await run(
    settings.commitSettings({
      defaults: {},
      checkouts: [
        {
          ...reviewed,
          overrides: {
            environment: { A: { type: "set", value: "" }, B: { type: "set", value: "old" } },
            beforeWorktreeRemoval: { type: "set", value: [] },
          },
        },
      ],
    }),
  );
  await run(
    settings.commitSettings({
      defaults: {},
      checkouts: [
        {
          ...reviewed,
          overrides: {
            environment: { B: { type: "clear" }, C: { type: "set", value: "new" } },
          },
        },
      ],
    }),
  );
  expect((await run(checkouts.read("demo")))?.overrides).toEqual({
    environment: { A: "", C: "new" },
    beforeWorktreeRemoval: [],
  });
  await run(checkouts.updateTrust("demo", { kind: "decline" }, "/demo"));
  expect((await run(checkouts.read("demo")))?.trustDeclined).toBe(true);
  await run(
    settings.commitSettings({ defaults: {}, checkouts: [{ ...reviewed, repoPath: "/new" }] }),
  );
  await expect(
    run(checkouts.updateTrust("demo", { kind: "trust", commandsDigest: null }, "/demo")),
  ).rejects.toThrow("changed");
  await expect(
    run(settings.commitSettings({ defaults: {}, checkouts: [reviewed] })),
  ).rejects.toThrow("Review");
  const moved = await run(checkouts.read("demo"));
  expect(moved?.repoPath).toBe("/new");
  expect(moved?.trustDeclined).toBeFalsy();
});

test("edits the actions, hooks, and copy paths that an upgrade kept on the checkout", async () => {
  const checkouts = createSqliteWorkspaceCheckouts(fixture.store);
  const settings = createSqliteRunnerSettings(fixture.store);
  const checkout = { workspaceId: "demo", repoPath: "/demo", worktreeBasePath: null };
  const action = (id: string) => ({
    id,
    icon: "play" as const,
    name: id,
    command: `run ${id}`,
    runOnWorktreeCreate: true,
    waitBeforeAgentStart: false,
  });
  await run(checkouts.create(checkout));
  // Position 1 belongs to a server action, so the kept actions have a gap.
  await run(
    fixture.store.withRunnerStore("test", (session) =>
      session.execute(
        (db) =>
          db.insert(runnerWorkspaceOverrides).values({
            workspaceId: "demo",
            localActionsJson: JSON.stringify([
              { position: 0, action: action("setup") },
              { position: 2, action: action("test") },
              { position: 3, action: action("lint") },
            ]),
            localDefaultActionId: "setup",
            localBeforeRemovalJson: JSON.stringify(["make clean"]),
            localCopyPathsJson: JSON.stringify([".env"]),
          }),
        "test",
      ),
    ),
  );
  const save = (local: NonNullable<MachineEdits["local"]>) =>
    run(
      settings.commitSettings({
        defaults: {},
        checkouts: [{ ...checkout, expectedRepoPath: "/demo", overrides: { local } }],
      }),
    );
  const read = async () => (await run(checkouts.read("demo")))?.local;

  await save({ actions: ["lint", "setup", "test"] });
  expect(await read()).toEqual({
    actions: [
      { position: 0, action: action("lint") },
      { position: 2, action: action("setup") },
      { position: 3, action: action("test") },
    ],
    defaultActionId: "setup",
    beforeWorktreeRemoval: ["make clean"],
    worktreeCopyPaths: [".env"],
  });

  await save({ actions: ["lint", "test"], beforeWorktreeRemoval: { type: "clear" } });
  expect(await read()).toEqual({
    actions: [
      { position: 0, action: action("lint") },
      { position: 3, action: action("test") },
    ],
    worktreeCopyPaths: [".env"],
  });

  // An edit cannot bring back an action that another client deleted.
  await save({ actions: ["setup"], worktreeCopyPaths: { type: "clear" } });
  expect(await read()).toBeUndefined();
});
