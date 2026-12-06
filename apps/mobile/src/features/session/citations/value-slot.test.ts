import { describe, expect, test } from "bun:test";
import { createValueSlot } from "./value-slot";

describe("createValueSlot", () => {
  test("keeps the last value and tells its listeners until they stop", () => {
    const slot = createValueSlot<string | null>(null);
    let calls = 0;
    const stop = slot.subscribe(() => {
      calls += 1;
    });
    slot.set("a");
    expect(slot.read()).toBe("a");
    stop();
    slot.set("b");
    expect(slot.read()).toBe("b");
    expect(calls).toBe(1);
  });
});
