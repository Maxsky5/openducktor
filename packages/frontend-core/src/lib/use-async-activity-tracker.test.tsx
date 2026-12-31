import "../test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { enableReactActEnvironment } from "../test-support/react-act-environment";
import { createHookHarness as createSharedHookHarness } from "../test-support/react-hook-harness";
import { useAsyncActivityTracker } from "./use-async-activity-tracker";

enableReactActEnvironment();

const createHookHarness = () => createSharedHookHarness(useAsyncActivityTracker, undefined);

describe("useAsyncActivityTracker", () => {
  test("keeps a key in flight until its last work ends", async () => {
    const harness = createHookHarness();
    await harness.mount();

    const ends: Array<ReturnType<ReturnType<typeof useAsyncActivityTracker>["begin"]>> = [];
    await harness.run((tracker) => {
      ends.push(tracker.begin("session-key"), tracker.begin("session-key"));
    });

    await harness.run(() => ends[0]?.());
    expect(harness.getLatest().hasInFlight("session-key")).toBe(true);
    expect(harness.getLatest().isActive("session-key")).toBe(true);

    // A work ends one time, so a second call does not end the other work.
    await harness.run(() => ends[0]?.());
    expect(harness.getLatest().hasInFlight("session-key")).toBe(true);

    await harness.run(() => ends[1]?.());
    expect(harness.getLatest().hasInFlight("session-key")).toBe(false);
    expect(harness.getLatest().isActive("session-key")).toBe(false);

    await harness.unmount();
  });
});
