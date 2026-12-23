import { describe, expect, test } from "bun:test";
import { createMemoryClientStorage } from "@openducktor/frontend-core/platform/client-storage";
import { readSessionScope, saveSessionScope } from "./session-scope";

describe("session scope", () => {
  test("lists every workspace until the user chooses a scope", () => {
    expect(readSessionScope(createMemoryClientStorage())).toBe("all");
  });

  test("reads back the last choice", () => {
    const storage = createMemoryClientStorage();
    saveSessionScope(storage, "current");
    expect(readSessionScope(storage)).toBe("current");
    saveSessionScope(storage, "all");
    expect(readSessionScope(storage)).toBe("all");
  });
});
