import { describe, expect, test } from "bun:test";
import { normalizeTaskLabel } from "./task-labels";

describe("task-labels", () => {
  test("stores a typed label in lower case with dashes for spaces", () => {
    expect(normalizeTaskLabel("  Needs   Review ")).toBe("needs-review");
    expect(normalizeTaskLabel("API")).toBe("api");
    expect(normalizeTaskLabel("   ")).toBe("");
  });
});
