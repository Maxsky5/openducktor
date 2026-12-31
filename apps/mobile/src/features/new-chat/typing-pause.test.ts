import { afterEach, expect, jest, test } from "bun:test";
import { whenTypingPauses } from "./typing-pause";

afterEach(() => {
  jest.useRealTimers();
});

const settled = async (promise: Promise<void>): Promise<boolean> =>
  Promise.race([promise.then(() => true), Promise.resolve().then(() => Promise.resolve(false))]);

test("a user who does not type waits for nothing", async () => {
  await whenTypingPauses({ current: null });
  await whenTypingPauses({ current: Date.now() - 1000 });
});

test("each letter moves the end of the wait", async () => {
  jest.useFakeTimers();
  const lastTypedAt = { current: Date.now() };
  let isPaused = false;
  const paused = whenTypingPauses(lastTypedAt).then(() => {
    isPaused = true;
  });
  jest.advanceTimersByTime(400);
  lastTypedAt.current = Date.now();
  jest.advanceTimersByTime(400);
  await settled(paused);
  expect(isPaused).toBe(false);
  jest.advanceTimersByTime(100);
  await paused;
  expect(isPaused).toBe(true);
});
