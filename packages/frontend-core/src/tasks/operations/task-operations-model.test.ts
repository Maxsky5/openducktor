import { describe, expect, test } from "bun:test";
import {
  requireWorkspaceRef,
  toNormalizedTitle,
  toUpdateSuccessDescription,
  WORKSPACE_REQUIRED_ERROR,
} from "./task-operations-model";

describe("task-operations-model", () => {
  test("returns the active workspace or throws when missing", () => {
    expect(requireWorkspaceRef("workspace-1")).toEqual({ workspaceId: "workspace-1" });
    expect(() => requireWorkspaceRef(null)).toThrow(WORKSPACE_REQUIRED_ERROR);
  });

  test("normalizes titles and update descriptions", () => {
    expect(toNormalizedTitle("  Task title  ")).toBe("Task title");
    expect(toUpdateSuccessDescription("T-1", { title: "  New title  " })).toBe("New title");
    expect(toUpdateSuccessDescription("T-1", { title: "   " })).toBe("T-1");
  });
});
