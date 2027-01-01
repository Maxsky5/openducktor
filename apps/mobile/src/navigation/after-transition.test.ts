import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { runAfterSheetClose, runAfterTransition } from "./after-transition";

type Listener = (event: { data: { closing: boolean } }) => void;

const createNavigation = () => {
  const listeners = new Set<Listener>();
  return {
    listeners,
    addListener: (_type: "transitionEnd", listener: Listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    end: (closing: boolean) => {
      for (const listener of listeners) listener({ data: { closing } });
    },
  };
};

describe("runAfterTransition", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("runs the task once when the opening slide ends", () => {
    const navigation = createNavigation();
    const task = jest.fn();
    runAfterTransition(navigation, task);
    jest.advanceTimersByTime(200);
    expect(task).not.toHaveBeenCalled();
    navigation.end(false);
    expect(task).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1000);
    expect(task).toHaveBeenCalledTimes(1);
    expect(navigation.listeners.size).toBe(0);
  });

  test("runs the task after a short wait when no slide runs", () => {
    const task = jest.fn();
    runAfterTransition(createNavigation(), task);
    jest.advanceTimersByTime(1000);
    expect(task).toHaveBeenCalledTimes(1);
  });

  test("does not run the task when the screen closes or loses focus first", () => {
    const navigation = createNavigation();
    const task = jest.fn();
    const cancel = runAfterTransition(navigation, task);
    navigation.end(true);
    expect(task).not.toHaveBeenCalled();
    cancel();
    jest.advanceTimersByTime(1000);
    expect(task).not.toHaveBeenCalled();
    expect(navigation.listeners.size).toBe(0);
  });
});

describe("runAfterSheetClose", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test.each([
    { reducedMotion: false, callsAtOnce: 0 },
    { reducedMotion: true, callsAtOnce: 1 },
  ])("waits only for a sheet that slides (%p)", ({ reducedMotion, callsAtOnce }) => {
    const task = jest.fn();
    runAfterSheetClose(reducedMotion, task);
    expect(task).toHaveBeenCalledTimes(callsAtOnce);
    jest.advanceTimersByTime(1000);
    expect(task).toHaveBeenCalledTimes(1);
  });
});
