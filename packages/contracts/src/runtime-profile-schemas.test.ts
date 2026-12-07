import { describe, expect, test } from "bun:test";
import {
  matchesSessionRuntimeProfile,
  runtimeProfileVariableSchema,
} from "./runtime-profile-schemas";

describe("runtime-profile-schemas", () => {
  test("rejects secret variable values in host data schema", () => {
    expect(runtimeProfileVariableSchema.safeParse({ name: "API_KEY", secret: true }).success).toBe(
      true,
    );
    expect(
      runtimeProfileVariableSchema.safeParse({
        name: "API_KEY",
        secret: true,
        value: "secret-123",
      }).success,
    ).toBe(false);
  });

  test("matches session and model runtime profiles consistently across omitted and explicit fields", () => {
    expect(matchesSessionRuntimeProfile("codex", undefined, undefined)).toBe(true);
    expect(matchesSessionRuntimeProfile("codex", "codex", undefined)).toBe(true);
    expect(matchesSessionRuntimeProfile("codex", undefined, "codex")).toBe(true);
    expect(matchesSessionRuntimeProfile("codex", "codex", "codex")).toBe(true);
    expect(matchesSessionRuntimeProfile("codex", "codex:work", undefined)).toBe(true);
    expect(matchesSessionRuntimeProfile("codex", undefined, "codex:work")).toBe(true);
    expect(matchesSessionRuntimeProfile("codex", "codex:work", "codex:work")).toBe(true);
    expect(matchesSessionRuntimeProfile("codex", "codex:work", "codex:personal")).toBe(false);
    expect(matchesSessionRuntimeProfile("codex", "codex:work", "codex")).toBe(false);
    expect(matchesSessionRuntimeProfile("codex", "codex", "codex:work")).toBe(false);
  });
});
