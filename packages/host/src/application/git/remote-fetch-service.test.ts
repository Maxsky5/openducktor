import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { createGitPortTestDouble } from "../../test-support/service-test-doubles";
import { createRemoteFetchService } from "./remote-fetch-service";

const createHarness = (
  fetchRemote: (remote: string) => Effect.Effect<string> = Effect.succeed,
  options?: {
    refspecs?: string[];
    fetchRemoteTargetRef?: (
      remote: string,
      sourceRef: string,
      trackingRef: string,
    ) => Effect.Effect<{ outcome: "fetched"; output: string } | { outcome: "missing" }>;
  },
) => {
  const calls: string[] = [];
  const targetCalls: string[] = [];
  const service = createRemoteFetchService(
    createGitPortTestDouble({
      fetchRemote: (repoPath, remote) =>
        Effect.suspend(() => {
          calls.push(`${repoPath}:${remote}`);
          return fetchRemote(remote);
        }),
      readRemoteFetchRefspecs: (_repoPath, remote) =>
        Effect.succeed(options?.refspecs ?? [`+refs/heads/*:refs/remotes/${remote}/*`]),
      fetchRemoteTargetRef: (repoPath, remote, sourceRef, trackingRef) =>
        Effect.suspend(() => {
          targetCalls.push(`${repoPath}:${remote}:${sourceRef}:${trackingRef}`);
          return options?.fetchRemoteTargetRef
            ? options.fetchRemoteTargetRef(remote, sourceRef, trackingRef)
            : Effect.succeed({ outcome: "fetched" as const, output: `Fetched ${sourceRef}` });
        }),
    }),
  );
  return { service, calls, targetCalls };
};

const runWithClock = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())));

describe("remote fetch service", () => {
  test("skips a remote that a fetch of the last 5 minutes updated, unless forced", async () => {
    const { service, calls } = createHarness();
    const fetch = (remote: string, force = false) =>
      service.fetch({ repoPath: "/repo", remote, force });

    const outcomes = await runWithClock(
      Effect.gen(function* () {
        const first = yield* fetch("origin");
        const fresh = yield* fetch("origin");
        // Another remote has its own fetch time.
        const backup = yield* fetch("backup");
        const forced = yield* fetch("origin", true);
        yield* TestClock.adjust("5 minutes");
        const stale = yield* fetch("origin");
        return [first, fresh, backup, forced, stale].map((result) => result.outcome);
      }),
    );

    expect(outcomes).toEqual(["fetched", "fresh", "fetched", "fetched", "fetched"]);
    expect(calls).toEqual(["/repo:origin", "/repo:backup", "/repo:origin", "/repo:origin"]);
  });

  test("a call during a fetch of the same remote waits for that fetch", async () => {
    const release = Deferred.makeUnsafe<void>();
    const { service, calls } = createHarness((remote) =>
      Deferred.await(release).pipe(Effect.as(`Fetched ${remote}`)),
    );

    const results = await runWithClock(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(
          service.fetch({ repoPath: "/repo", remote: "origin", force: false }),
        );
        yield* Effect.yieldNow;
        const forced = yield* Effect.forkChild(
          service.fetch({ repoPath: "/repo", remote: "origin", force: true }),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(release, undefined);
        return [yield* Fiber.join(first), yield* Fiber.join(forced)];
      }),
    );

    expect(results).toEqual([
      { outcome: "fetched", output: "Fetched origin" },
      { outcome: "fetched", output: "Fetched origin" },
    ]);
    expect(calls).toEqual(["/repo:origin"]);
  });

  test("a fetch that does not finish in time fails, and the next call fetches again", async () => {
    let hangs = true;
    const { service, calls } = createHarness((remote) =>
      hangs ? Effect.never : Effect.succeed(`Fetched ${remote}`),
    );
    const fetch = () => service.fetch({ repoPath: "/repo", remote: "origin", force: false });

    const [failure, retry] = await runWithClock(
      Effect.gen(function* () {
        const pending = yield* Effect.forkChild(Effect.flip(fetch()));
        yield* TestClock.adjust("61 seconds");
        const failed = yield* Fiber.join(pending);
        hangs = false;
        return [failed, yield* fetch()] as const;
      }),
    );

    expect(failure.message).toBe("git fetch origin did not finish in time.");
    expect(retry).toEqual({ outcome: "fetched", output: "Fetched origin" });
    expect(calls).toEqual(["/repo:origin", "/repo:origin"]);
  });

  test("fetchTargetRef shares configured remote fetch when covered and uses targeted fetch when uncovered", async () => {
    const { service, calls, targetCalls } = createHarness(
      (remote) => Effect.succeed(`Fetched ${remote}`),
      {
        refspecs: ["+refs/heads/main:refs/remotes/origin/stable"],
        fetchRemoteTargetRef: (_remote, sourceRef) =>
          sourceRef === "refs/heads/deleted"
            ? Effect.succeed({ outcome: "missing" as const })
            : Effect.succeed({ outcome: "fetched" as const, output: `Fetched ${sourceRef}` }),
      },
    );

    const results = await runWithClock(
      Effect.gen(function* () {
        // Covered renamed mapping uses the shared configured remote fetch.
        const covered = yield* service.fetchTargetRef({
          repoPath: "/repo",
          remote: "origin",
          sourceRef: "refs/heads/main",
          trackingRef: "refs/remotes/origin/stable",
        });
        // Uncovered branch uses targeted single-ref fetch with the exact source/destination pair.
        const uncovered = yield* service.fetchTargetRef({
          repoPath: "/repo",
          remote: "origin",
          sourceRef: "refs/heads/beta",
          trackingRef: "refs/remotes/origin/beta",
        });
        const missing = yield* service.fetchTargetRef({
          repoPath: "/repo",
          remote: "origin",
          sourceRef: "refs/heads/deleted",
          trackingRef: "refs/remotes/origin/deleted",
        });
        return { covered, uncovered, missing };
      }),
    );

    expect(results).toEqual({
      covered: { outcome: "fetched", output: "Fetched origin" },
      uncovered: { outcome: "fetched", output: "Fetched refs/heads/beta" },
      missing: { outcome: "missing" },
    });
    expect(calls).toEqual(["/repo:origin"]);
    expect(targetCalls).toEqual([
      "/repo:origin:refs/heads/beta:refs/remotes/origin/beta",
      "/repo:origin:refs/heads/deleted:refs/remotes/origin/deleted",
    ]);
  });
});
