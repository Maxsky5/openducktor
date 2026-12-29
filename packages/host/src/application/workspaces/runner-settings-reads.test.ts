import { expect, mock, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { HostOperationError } from "../../effect/host-errors";
import type { RunnerInventory } from "../../ports/runner-settings-port";
import { CurrentRunner } from "../../ports/runner-registry-port";
import type { ReportedRunnerSettingsValues } from "../../ports/settings-config-port";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { VIEW_WAIT_MS } from "../runners/observe-online-runner";
import { viewRunnerInventory } from "./runner-settings-reads";

const LAPTOP = "00000000-0000-4000-8000-0000000000aa";
const report = (runnerId: string, repoPath: string): ReportedRunnerSettingsValues => ({
  runnerId,
  runtimes: new Map(),
  checkouts: new Map([
    [
      "repo",
      {
        repoPath,
        worktreeBasePath: null,
        defaultWorktreeBasePath: "/worktrees",
        effectiveWorktreeBasePath: "/worktrees",
      },
    ],
  ]),
});
const folders = ({ values }: RunnerInventory) =>
  [TEST_RUNNER_ID, LAPTOP].map((id) => values.get(id)?.checkouts.get("repo")?.repoPath);

test("a view does not wait for a runner that hangs, and reports its late answer or failure", async () => {
  const runners = createTestRunnerRegistry([
    { runnerId: TEST_RUNNER_ID, workspaceId: "repo" },
    { runnerId: LAPTOP, workspaceId: "repo" },
  ]);
  let laptop: Effect.Effect<string, HostOperationError> = Effect.succeed("/laptop/repo");
  const changed = mock(() => Effect.void);
  const failures: Error[] = [];
  const view = viewRunnerInventory(
    runners.registry,
    {
      readValues: () =>
        Effect.gen(function* () {
          const runnerId = (yield* CurrentRunner)!.authority.runnerId;
          return report(runnerId, runnerId === LAPTOP ? yield* laptop : "/repo");
        }),
    },
    changed,
    (error) => Effect.sync(() => failures.push(error)),
  );
  const lateView = Effect.gen(function* () {
    const running = yield* Effect.forkChild(view());
    yield* TestClock.adjust(VIEW_WAIT_MS);
    return folders(yield* Fiber.join(running));
  });
  const answer = (hung: Deferred.Deferred<string>, folder: string) =>
    Deferred.succeed(hung, folder).pipe(Effect.andThen(TestClock.adjust(0)));

  await Effect.runPromise(
    Effect.gen(function* () {
      const first = Deferred.makeUnsafe<string>();
      laptop = Deferred.await(first);
      expect(yield* lateView).toEqual(["/repo", undefined]);
      yield* answer(first, "/laptop/repo");
      expect(changed).toHaveBeenCalledTimes(1);

      // A computer that sleeps keeps its last folder on screen. The same answer changes nothing.
      const same = Deferred.makeUnsafe<string>();
      laptop = Deferred.await(same);
      expect(yield* lateView).toEqual(["/repo", "/laptop/repo"]);
      expect(yield* lateView).toEqual(["/repo", "/laptop/repo"]);
      yield* answer(same, "/laptop/repo");
      expect(changed).toHaveBeenCalledTimes(1);

      const moved = Deferred.makeUnsafe<string>();
      laptop = Deferred.await(moved);
      expect(yield* lateView).toEqual(["/repo", "/laptop/repo"]);
      yield* answer(moved, "/laptop/moved");
      expect(changed).toHaveBeenCalledTimes(2);
      expect(failures).toEqual([]);

      const broken = Deferred.makeUnsafe<string, HostOperationError>();
      laptop = Deferred.await(broken);
      expect(yield* lateView).toEqual(["/repo", "/laptop/moved"]);
      const failure = new HostOperationError({
        operation: "runnerSettings.read",
        message: "The runner store is damaged.",
      });
      yield* Deferred.fail(broken, failure).pipe(Effect.andThen(TestClock.adjust(0)));
      expect(failures).toEqual([failure]);
      expect(changed).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  runners.close();
});
