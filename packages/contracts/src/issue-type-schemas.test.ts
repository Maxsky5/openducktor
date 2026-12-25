import { describe, expect, test } from "bun:test";
import { issueTypeSchema } from "./issue-type-schemas";

describe("issue type schema", () => {
  test("rejects any value that is not a fixed issue type", () => {
    for (const issueType of ["article", "Task", ""])
      expect(issueTypeSchema.safeParse(issueType).success).toBe(false);
  });
});
