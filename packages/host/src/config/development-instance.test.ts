import { describe, expect, test } from "bun:test";
import {
  OPENDUCKTOR_DEV_INSTANCE_ENV,
  resolveDevelopmentInstanceId,
  resolveDevelopmentInstanceIdFromEnvironment,
} from "./development-instance";

describe("development instance identity", () => {
  test("derives a stable identity from the canonical worktree path", () => {
    const canonicalPath = "/worktrees/openducktor/feature-a";
    const electronId = resolveDevelopmentInstanceId(canonicalPath, (path) => path);

    expect(electronId).toMatch(/^electron-[a-f0-9]{12}$/);
    expect(
      resolveDevelopmentInstanceId("/worktrees/openducktor/feature-a-link", () => canonicalPath),
    ).toBe(electronId);
  });

  test("reads only valid development instance values from the environment", () => {
    const developmentInstanceId: string = resolveDevelopmentInstanceIdFromEnvironment({
      [OPENDUCKTOR_DEV_INSTANCE_ENV]: "browser-0123456789ab",
    });
    expect(developmentInstanceId).toBe("browser-0123456789ab");

    expect(() => resolveDevelopmentInstanceIdFromEnvironment({})).toThrow(
      "OPENDUCKTOR_DEV_INSTANCE is required",
    );
    expect(() =>
      resolveDevelopmentInstanceIdFromEnvironment({
        [OPENDUCKTOR_DEV_INSTANCE_ENV]: "../other-worktree",
      }),
    ).toThrow("OPENDUCKTOR_DEV_INSTANCE must match");
  });

  test("reports the workspace root when canonical path resolution fails", () => {
    const cause = new Error("path is unavailable");

    expect(() =>
      resolveDevelopmentInstanceId("/missing/worktree", () => {
        throw cause;
      }),
    ).toThrow("Failed to resolve the canonical workspace path: /missing/worktree.");
  });
});
