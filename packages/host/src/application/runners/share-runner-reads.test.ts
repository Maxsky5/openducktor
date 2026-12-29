import { expect, test } from "bun:test";
import { Effect } from "effect";
import type { RunnerConnection } from "../../ports/runner-registry-port";
import { withRunner } from "../../ports/runner-registry-port";
import { shareRunnerReads } from "./share-runner-reads";

// SAFETY: The shared reads use a connection only as an identity.
const connection = () => ({}) as RunnerConnection;

test("concurrent callers share the next read of their link and never join a started read", async () => {
  const begun = Promise.withResolvers<void>();
  const first = Promise.withResolvers<void>();
  let value = "before";
  let reads = 0;
  const read = shareRunnerReads(
    Effect.promise(async () => {
      reads += 1;
      const result = value;
      begun.resolve();
      if (reads === 1) await first.promise;
      return result;
    }),
  );
  const link = connection();
  const call = (target = link) => Effect.runPromise(withRunner(target, read()));
  const started = call();
  await begun.promise;
  value = "after";
  const later = [call(), call(), call()];
  expect(await call(connection())).toBe("after");
  first.resolve();
  expect(await started).toBe("before");
  expect(await Promise.all(later)).toEqual(["after", "after", "after"]);
  expect(reads).toBe(3);
  await call();
  expect(reads).toBe(4);
});

test("a caller that stops keeps the read of the others, and a failure reaches each caller", async () => {
  const gate = Promise.withResolvers<void>();
  const read = shareRunnerReads(
    Effect.andThen(
      Effect.promise(() => gate.promise),
      Effect.fail("offline"),
    ),
  );
  const link = connection();
  const stopped = new AbortController();
  const call = (signal?: AbortSignal) =>
    Effect.runPromise(withRunner(link, Effect.flip(read())), signal && { signal });
  const running = call();
  const cancelled = call(stopped.signal).catch(() => "stopped");
  const waiting = call();
  stopped.abort();
  expect(await cancelled).toBe("stopped");
  gate.resolve();
  expect(await Promise.all([running, waiting])).toEqual(["offline", "offline"]);
});
