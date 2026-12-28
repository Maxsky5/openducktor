import { describe, expect, test } from "bun:test";
import { getPriorityLabel, toPriorityLevel } from "./kanban-task-badge-model";

describe("task badge labels", () => {
  test("shows an unknown priority as P4", () => {
    expect([0, 1, 2, 3, 4, 9].map(toPriorityLevel)).toEqual([0, 1, 2, 3, 4, 4]);
    expect(getPriorityLabel(0)).toEqual({ label: "P0", hint: "Critical" });
    expect(getPriorityLabel(4)).toEqual({ label: "P4", hint: "Very low" });
  });
});
