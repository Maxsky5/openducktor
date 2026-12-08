import { describe, expect, test } from "bun:test";
import { sessionMcpServerOverridesSchema } from "./index";

describe("sessionMcpServerOverridesSchema", () => {
  test("accepts user overrides and rejects managed OpenDucktor server names", () => {
    expect(sessionMcpServerOverridesSchema.parse({ github: false, linear: true })).toEqual({
      github: false,
      linear: true,
    });
    expect(sessionMcpServerOverridesSchema.safeParse({ openducktor: false }).success).toBe(false);
    expect(
      sessionMcpServerOverridesSchema.safeParse({ openducktor_workflows: false }).success,
    ).toBe(false);
  });
});
