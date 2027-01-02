import { describe, expect, test } from "bun:test";
import type { BranchAutoUpdateSnapshot, RepoConfig } from "@openducktor/contracts";
import { RUNNER_BRANCH_UPDATE_CAPABILITY } from "@openducktor/contracts/runner-link";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { type HostError, HostOperationError } from "../../effect/host-errors";
import { selectedRunnerId } from "../../ports/runner-registry-port";
import type {
  TargetBranchUpdateInput,
  TargetBranchUpdatePort,
} from "../../ports/target-branch-update-port";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { blockSharedSettings } from "../../test-support/repo-settings-test-doubles";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { createTestRunnerConnection } from "../../test-support/test-runner";
import {
  localRepoSettingsRead,
  type RepoSettingsRead,
} from "../workspaces/shared-repo-settings-reads";
import { createBranchAutoUpdateService } from "./branch-auto-update-service";

const LAPTOP = "00000000-0000-4000-8000-000000000011";
const SERVER = "00000000-0000-4000-8000-000000000022";
const START = Date.parse("2027-01-01T00:00:00.000Z");

const settle = Effect.gen(function* () {
  for (let step = 0; step < 40; step += 1) yield* Effect.yieldNow;
});
const advance = (minutes: number) =>
  TestClock.adjust(`${minutes} minutes`).pipe(Effect.andThen(settle));
const runWithClock = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(
    TestClock.setTime(START).pipe(Effect.andThen(effect), Effect.provide(TestClock.layer())),
  );

const createHarness = (
  workspaces: Record<string, Partial<RepoConfig>>,
  bindings: { runnerId: string; workspaceId: string }[],
  options: {
    update?: TargetBranchUpdatePort["update"];
    read?: (
      saved: RepoSettingsRead,
      runnerId: string,
    ) => Effect.Effect<RepoSettingsRead, HostError>;
    capabilities?: readonly string[];
  } = {},
) => {
  const saved = new Map(
    Object.entries(workspaces).map(([workspaceId, fields]) => [
      workspaceId,
      repoConfigFixture({ workspaceId, checkouts: [], ...fields }),
    ]),
  );
  const runners = createTestRunnerRegistry(bindings);
  const calls: (TargetBranchUpdateInput & { runnerId: string })[] = [];
  const snapshots: BranchAutoUpdateSnapshot[] = [];
  const failures: string[] = [];
  let configFailure: HostOperationError | null = null;
  const connect = (runnerId: string) =>
    Effect.gen(function* () {
      const connection = {
        ...createTestRunnerConnection(runnerId),
        capabilities: options.capabilities ?? [RUNNER_BRANCH_UPDATE_CAPABILITY],
      };
      yield* runners.attach(connection, { appVersion: "1.0.0", platform: "linux" });
      yield* runners.setStatus(connection, "online");
      return connection;
    });
  const service = createBranchAutoUpdateService({
    runners,
    settingsConfig: {
      readConfig: () =>
        Effect.suspend(() =>
          configFailure
            ? Effect.fail(configFailure)
            : // SAFETY: the service reads only the workspaces of the config.
              Effect.succeed({ workspaces: Object.fromEntries(saved) } as never),
        ),
    },
    workspaceSettings: {
      readRepoSettings: (workspace) =>
        Effect.gen(function* () {
          const runnerId = yield* selectedRunnerId;
          const workspaceId = workspace instanceof Object ? workspace.workspaceId : workspace;
          const read = localRepoSettingsRead({
            ...saved.get(workspaceId)!,
            checkouts: [{ runnerId, checkout: { repoPath: `/${runnerId}/${workspaceId}` } }],
          });
          const result = options.read ? yield* options.read(read, runnerId) : read;
          return { ...result, inheritedModels: [] };
        }).pipe(
          Effect.mapError(
            (cause) => new HostOperationError({ operation: "test", message: cause.message, cause }),
          ),
        ),
    },
    targetBranches: {
      update: (input) =>
        Effect.gen(function* () {
          calls.push({ ...input, runnerId: yield* selectedRunnerId });
          return yield* options.update
            ? options.update(input)
            : Effect.succeed({ outcome: "up_to_date" as const, branch: "main" });
        }),
    },
    publish: (snapshot) => snapshots.push(snapshot),
    logFailure: (message) => Effect.sync(() => void failures.push(message)),
  });
  return {
    calls,
    snapshots,
    failures,
    runners,
    connect,
    service,
    save: (workspaceId: string, fields: Partial<RepoConfig>) => {
      saved.set(workspaceId, { ...saved.get(workspaceId)!, ...fields });
      service.settingsChanged();
      return settle;
    },
    failConfigReads: (failure: HostOperationError | null) => {
      configFailure = failure;
    },
    /** Replaces the first links, which have no capability. */
    start: Effect.gen(function* () {
      for (const runnerId of new Set(bindings.map((binding) => binding.runnerId)))
        yield* connect(runnerId);
      yield* service.start();
      yield* settle;
    }),
  };
};

const enabled = (intervalMinutes = 5) => ({
  branchAutoUpdate: { enabled: true, intervalMinutes },
});
const workspaceIds = (calls: TargetBranchUpdateInput[]) =>
  calls.map(({ repoPath }) => repoPath.split("/").at(-1));

describe("automatic branch updates", () => {
  test("updates open workspaces with the option, each at its own interval", async () => {
    const h = createHarness(
      { fast: enabled(1), slow: enabled(3), off: {}, closed: { ...enabled(), closed: true } },
      ["fast", "slow", "off", "closed"].map((workspaceId) => ({ runnerId: LAPTOP, workspaceId })),
    );
    await runWithClock(
      Effect.gen(function* () {
        yield* h.start;
        expect(workspaceIds(h.calls).sort()).toEqual(["fast", "slow"]);
        expect(h.calls[0]?.targetBranch).toEqual({ remote: "origin", branch: "main" });
        expect(h.service.getSnapshot({ workspaceId: "fast" })).toEqual({
          workspaceId: "fast",
          checkouts: [
            {
              runnerId: LAPTOP,
              result: {
                outcome: "up_to_date",
                branch: "main",
                checkedAt: "2027-01-01T00:00:00.000Z",
              },
            },
          ],
        });

        h.calls.length = 0;
        yield* advance(1);
        yield* advance(1);
        expect(workspaceIds(h.calls)).toEqual(["fast", "fast"]);
        yield* advance(1);
        expect(workspaceIds(h.calls.slice(2)).sort()).toEqual(["fast", "slow"]);

        yield* h.service.shutdown();
        h.calls.length = 0;
        yield* advance(10);
        expect(h.calls).toEqual([]);
      }),
    );
  });

  test("counts the interval from the end of an update and never overlaps two", async () => {
    const release = Deferred.makeUnsafe<void>();
    const h = createHarness({ repo: enabled(5) }, [{ runnerId: LAPTOP, workspaceId: "repo" }], {
      update: () =>
        Deferred.await(release).pipe(Effect.as({ outcome: "up_to_date" as const, branch: "main" })),
    });
    await runWithClock(
      Effect.gen(function* () {
        yield* h.start;
        yield* advance(7);
        expect(h.calls).toHaveLength(1);
        yield* Deferred.succeed(release, undefined);
        yield* settle;
        yield* advance(4);
        expect(h.calls).toHaveLength(1);
        yield* advance(1);
        expect(h.calls).toHaveLength(2);
        yield* h.service.shutdown();
      }),
    );
  });

  test("applies a saved interval at once, and starts an update when it is already over", async () => {
    const h = createHarness({ repo: enabled(60) }, [{ runnerId: LAPTOP, workspaceId: "repo" }]);
    await runWithClock(
      Effect.gen(function* () {
        yield* h.start;
        yield* advance(10);
        yield* h.save("repo", enabled(30));
        expect(h.calls).toHaveLength(1);
        yield* advance(19);
        expect(h.calls).toHaveLength(1);
        yield* advance(1);
        expect(h.calls).toHaveLength(2);

        yield* advance(10);
        yield* h.save("repo", enabled(5));
        expect(h.calls).toHaveLength(3);
        yield* h.service.shutdown();
      }),
    );
  });

  test.each<[string, Partial<RepoConfig>, Partial<RepoConfig>]>([
    ["the option is off", { branchAutoUpdate: { enabled: false, intervalMinutes: 5 } }, enabled()],
    ["the workspace is closed", { closed: true }, { closed: false }],
  ])("stops and removes the result when %s, and starts again after", async (_name, off, on) => {
    const h = createHarness({ repo: enabled() }, [{ runnerId: LAPTOP, workspaceId: "repo" }]);
    await runWithClock(
      Effect.gen(function* () {
        yield* h.start;
        yield* h.save("repo", off);
        expect(h.snapshots.at(-1)).toEqual({ workspaceId: "repo", checkouts: [] });
        yield* advance(20);
        expect(h.calls).toHaveLength(1);

        yield* h.save("repo", on);
        expect(h.calls).toHaveLength(2);
        expect(h.snapshots.at(-1)?.checkouts).toHaveLength(1);
        yield* h.service.shutdown();
      }),
    );
  });

  test("starts an update when the user asks, and replies with its result", async () => {
    let clean = false;
    const h = createHarness({ repo: enabled(60) }, [{ runnerId: LAPTOP, workspaceId: "repo" }], {
      update: () =>
        Effect.sync(() =>
          clean
            ? { outcome: "up_to_date", branch: "main" }
            : { outcome: "not_updated", branch: "main", message: "Commit first." },
        ),
    });
    await runWithClock(
      Effect.gen(function* () {
        const checkout = { runnerId: LAPTOP, workspaceId: "repo" };
        yield* h.start;
        clean = true;
        const reply = yield* h.service.updateNow(checkout);
        expect(reply.checkouts).toMatchObject([
          { runnerId: LAPTOP, result: { outcome: "up_to_date" } },
        ]);
        expect(h.calls).toHaveLength(2);

        // The next interval starts at the end of this update.
        yield* advance(59);
        expect(h.calls).toHaveLength(2);
        yield* advance(1);
        expect(h.calls).toHaveLength(3);
        yield* h.service.shutdown();
      }),
    );
  });

  test("replies when the runner leaves, and refuses a runner without updates", async () => {
    let block = false;
    const h = createHarness({ repo: enabled() }, [{ runnerId: LAPTOP, workspaceId: "repo" }], {
      update: () =>
        block ? Effect.never : Effect.succeed({ outcome: "up_to_date", branch: "main" }),
    });
    await runWithClock(
      Effect.gen(function* () {
        const checkout = { runnerId: LAPTOP, workspaceId: "repo" };
        yield* h.start;
        block = true;
        const asked = yield* Effect.forkChild(h.service.updateNow(checkout));
        yield* settle;
        yield* h.runners.detached(yield* h.runners.registry.resolve({ runnerId: LAPTOP }));
        expect((yield* Fiber.join(asked)).checkouts).toEqual([]);

        const refused = yield* Effect.flip(h.service.updateNow(checkout));
        expect(refused.message).toContain("Check that the runner is online");
        yield* h.service.shutdown();
      }),
    );
  });

  test("reads the option again before each update, so a change of another process counts", async () => {
    let optionInStore = true;
    const h = createHarness({ repo: enabled() }, [{ runnerId: LAPTOP, workspaceId: "repo" }], {
      read: (read) =>
        Effect.succeed({
          ...read,
          local: {
            ...read.local,
            branchAutoUpdate: { enabled: optionInStore, intervalMinutes: 5 },
          },
        }),
    });
    await runWithClock(
      Effect.gen(function* () {
        yield* h.start;
        optionInStore = false;
        yield* advance(5);
        expect(h.calls).toHaveLength(1);
        expect(h.snapshots.at(-1)?.checkouts).toEqual([]);
        yield* h.service.shutdown();
      }),
    );
  });

  test("keeps machines apart: one fails or leaves, the other goes on", async () => {
    const h = createHarness(
      { repo: enabled() },
      [LAPTOP, SERVER].map((runnerId) => ({ runnerId, workspaceId: "repo" })),
      {
        update: ({ repoPath }) =>
          repoPath.includes(SERVER)
            ? Effect.fail(new HostOperationError({ operation: "git", message: "Disk error" }))
            : Effect.succeed({ outcome: "updated", branch: "main", commitOid: "abc" }),
      },
    );
    await runWithClock(
      Effect.gen(function* () {
        yield* h.start;
        const results = () =>
          Object.fromEntries(
            h.service
              .getSnapshot({ workspaceId: "repo" })
              .checkouts.map(({ runnerId, result }) => [runnerId, result]),
          );
        expect(results()).toMatchObject({
          [LAPTOP]: { outcome: "updated", commitOid: "abc" },
          [SERVER]: {
            outcome: "failed",
            branch: "main",
            message:
              "OpenDucktor could not check this branch. Read the error details and try again.",
            details: "Disk error",
          },
        });

        yield* h.runners.detached(yield* h.runners.registry.resolve({ runnerId: SERVER }));
        yield* settle;
        expect(Object.keys(results())).toEqual([LAPTOP]);
        expect(h.snapshots.at(-1)?.checkouts).toHaveLength(1);

        h.calls.length = 0;
        yield* h.connect(SERVER);
        yield* settle;
        expect(h.calls.map(({ runnerId }) => runnerId)).toEqual([SERVER]);
        yield* h.service.shutdown();
      }),
    );
  });

  test("gives no result when the runner leaves during an update", async () => {
    const h = createHarness({ repo: enabled() }, [{ runnerId: LAPTOP, workspaceId: "repo" }], {
      update: () => Effect.never,
    });
    await runWithClock(
      Effect.gen(function* () {
        yield* h.start;
        yield* h.runners.detached(yield* h.runners.registry.resolve({ runnerId: LAPTOP }));
        yield* settle;
        expect(h.snapshots.map(({ checkouts }) => checkouts)).toEqual([
          [{ runnerId: LAPTOP, result: null }],
          [],
        ]);
        yield* h.service.shutdown();
      }),
    );
  });

  test("shows a failed runner lookup and looks again at the next interval", async () => {
    const h = createHarness({ repo: enabled(1) }, [{ runnerId: LAPTOP, workspaceId: "repo" }]);
    const { resolve } = h.runners.registry;
    let lookups = 0;
    h.runners.registry.resolve = (target) => {
      lookups += 1;
      return lookups === 1
        ? Effect.fail(new HostOperationError({ operation: "db", message: "Database locked" }))
        : resolve(target);
    };
    await runWithClock(
      Effect.gen(function* () {
        yield* h.start;
        expect(h.calls).toEqual([]);
        expect(h.snapshots.at(-1)?.checkouts[0]?.result).toMatchObject({
          outcome: "failed",
          branch: null,
          details: "Database locked",
        });

        yield* advance(1);
        expect(h.calls).toHaveLength(1);
        expect(h.snapshots.at(-1)?.checkouts[0]?.result?.outcome).toBe("up_to_date");
        yield* advance(1);
        expect(h.calls).toHaveLength(2);
        expect(lookups).toBe(3);
        yield* h.service.shutdown();
      }),
    );
  });

  test("asks for an update of OpenDucktor on a machine without the operation", async () => {
    const h = createHarness({ repo: enabled() }, [{ runnerId: LAPTOP, workspaceId: "repo" }], {
      capabilities: [],
    });
    await runWithClock(h.start.pipe(Effect.andThen(h.service.shutdown())));
    expect(h.calls).toEqual([]);
    expect(h.snapshots.at(1)?.checkouts[0]?.result).toMatchObject({
      outcome: "failed",
      branch: "main",
      message: expect.stringContaining("Update OpenDucktor on this runner."),
    });
  });

  test("fails without a Git call when .openducktor.json hides the target", async () => {
    const h = createHarness({ repo: enabled() }, [{ runnerId: LAPTOP, workspaceId: "repo" }], {
      read: (read) => Effect.succeed(blockSharedSettings(read, ["defaultTargetBranch"])),
    });
    await runWithClock(h.start.pipe(Effect.andThen(h.service.shutdown())));
    expect(h.calls).toEqual([]);
    expect(h.snapshots.at(1)?.checkouts[0]?.result).toMatchObject({
      outcome: "failed",
      branch: null,
      message: expect.stringContaining(".openducktor.json is not valid JSON."),
    });
  });

  test("logs a failed read of the workspaces and keeps the running updates", async () => {
    const h = createHarness({ repo: enabled() }, [{ runnerId: LAPTOP, workspaceId: "repo" }]);
    await runWithClock(
      Effect.gen(function* () {
        yield* h.start;
        h.failConfigReads(new HostOperationError({ operation: "db", message: "Database locked" }));
        yield* h.save("repo", enabled(5));
        expect(h.failures).toEqual([
          "Automatic branch updates could not read the workspaces: Database locked",
        ]);
        yield* advance(5);
        expect(h.calls).toHaveLength(2);
        yield* h.service.shutdown();
      }),
    );
  });
});
