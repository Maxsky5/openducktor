import { afterEach, expect, test } from "bun:test";
import { Effect } from "effect";
import { createSqliteRunnerStoreManager } from "./sqlite-runner-store-manager";
import { createRunnerStoreFixture } from "./sqlite-runner-store-test-support";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

test("every runner store of one config root reads the same runner ID", async () => {
  const fixture = await createRunnerStoreFixture();
  cleanups.push(fixture.cleanup);
  const first = await run(fixture.store.runnerId());
  const other = createSqliteRunnerStoreManager({ configRoot: fixture.configRoot });
  cleanups.unshift(() => run(other.dispose()));

  expect(first).toMatch(/^[0-9a-f-]{36}$/);
  expect(await run(other.runnerId())).toBe(first);
  expect(await run(fixture.store.runnerId())).toBe(first);
});

test("a stopped runner store refuses new operations", async () => {
  const fixture = await createRunnerStoreFixture();
  cleanups.push(fixture.cleanup);
  await run(fixture.store.runnerId());
  await run(fixture.store.dispose());

  const failure = await run(Effect.flip(fixture.store.runnerId()));
  expect(failure.message).toContain("The runner store is stopping");
});
