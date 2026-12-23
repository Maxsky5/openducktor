import { describe, expect, test } from "bun:test";
import { createMemoryClientStorage } from "@openducktor/frontend-core/platform/client-storage";
import { createFeedbackFake } from "@openducktor/frontend-core/test-support/feedback-fake";
import { readSessionScope, saveSessionScope } from "./session-scope";

describe("session scope", () => {
  test("lists every workspace until the user chooses a scope", () => {
    expect(readSessionScope(createMemoryClientStorage())).toBe("all");
  });

  test("reads back the last choice", () => {
    const storage = createMemoryClientStorage();
    const feedback = createFeedbackFake();
    expect(saveSessionScope(storage, feedback, "current")).toBe(true);
    expect(readSessionScope(storage)).toBe("current");
    expect(saveSessionScope(storage, feedback, "all")).toBe(true);
    expect(readSessionScope(storage)).toBe("all");
    expect(feedback.shown).toEqual([]);
  });

  test("tells the user what to do when the device cannot save the choice", () => {
    const memory = createMemoryClientStorage();
    let full = true;
    const storage = {
      ...memory,
      setItem: (key: string, value: string) => {
        if (full) throw new Error("The device storage is full.");
        memory.setItem(key, value);
      },
    };
    const feedback = createFeedbackFake();

    expect(saveSessionScope(storage, feedback, "current")).toBe(false);
    expect(readSessionScope(storage)).toBe("all");
    expect(feedback.shownOf("error")).toEqual([
      {
        kind: "error",
        message: "Could not save the session list scope",
        options: {
          description:
            "Choose the scope again. If it fails again, free storage on this device. The device storage is full.",
        },
      },
    ]);

    full = false;
    expect(saveSessionScope(storage, feedback, "current")).toBe(true);
    expect(readSessionScope(storage)).toBe("current");
  });
});
