import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { createSqliteRunnerSettings } from "./sqlite-runner-settings";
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
        defaults: { claude: { enabled: false, executablePath: "/opt/claude" } },
      }),
    );

    expect([...(await run(settings.readValues())).runtimes]).toEqual([
      ["claude", { enabled: false, executablePath: "/opt/claude" }],
    ]);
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
