import { afterAll, beforeAll, jest } from "bun:test";
import { act, configure, getConfig } from "@testing-library/react";

const reactActEnvironment: typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean | undefined;
} = globalThis;

/** Gives Testing Library one fake clock for the tests in this scope. */
export function setupTestingLibraryFakeTimers(): void {
  let originalJest: PropertyDescriptor | undefined;
  let originalTimeout: number;
  let originalAsyncWrapper: ReturnType<typeof getConfig>["asyncWrapper"];

  beforeAll(async () => {
    // Happy DOM can already have zero-delay callbacks waiting on the real clock.
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    originalJest = Object.getOwnPropertyDescriptor(globalThis, "jest");
    originalTimeout = getConfig().asyncUtilTimeout;
    originalAsyncWrapper = getConfig().asyncWrapper;
    // Testing Library checks global Jest before advancing the clock in findBy and waitFor.
    Object.defineProperty(globalThis, "jest", { configurable: true, value: jest });
    configure({
      asyncUtilTimeout: 800,
      asyncWrapper: async (callback) => {
        // As the default wrapper: findBy and waitFor run without act() checks.
        const actEnvironment = reactActEnvironment.IS_REACT_ACT_ENVIRONMENT;
        reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
        try {
          const result = await callback();
          jest.advanceTimersByTime(0);
          // The fake clock leaves setImmediate real. It runs after every microtask that the due
          // timers queue, so a render that they start ends before the checks come back on.
          await new Promise((resolve) => setImmediate(resolve));
          return result;
        } finally {
          reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
        }
      },
    });
    jest.useFakeTimers();
  });

  afterAll(async () => {
    try {
      // Let Happy DOM drain its zero-delay timer queue before Bun removes the fake timers.
      await act(async () => jest.advanceTimersByTime(0));
    } finally {
      jest.useRealTimers();
      configure({ asyncUtilTimeout: originalTimeout, asyncWrapper: originalAsyncWrapper });
      if (originalJest) {
        Object.defineProperty(globalThis, "jest", originalJest);
      } else {
        Reflect.deleteProperty(globalThis, "jest");
      }
    }
  });
}
