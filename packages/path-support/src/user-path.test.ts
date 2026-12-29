import { describe, expect, test } from "bun:test";
import { normalizeUserPathInput, resolveNormalizedUserPath, resolveUserPath } from "./user-path";

const joinHomePath = (homeDir: string, relativePath: string) => `${homeDir}::${relativePath}`;

describe("user path helpers", () => {
  test("normalizes whitespace and quoted empty values", () => {
    expect(normalizeUserPathInput(`  "~/project"  `)).toBe("~/project");
    expect(normalizeUserPathInput(`  '~/project'  `)).toBe("~/project");
    expect(normalizeUserPathInput(`"~/project'`)).toBe(`"~/project'`);
    expect(normalizeUserPathInput(`"   "`)).toBe("");
  });

  test("supports caller-owned home path joining", () => {
    expect(
      resolveNormalizedUserPath("~/project", {
        homeDir: "/home/dev",
        joinHomePath,
      }),
    ).toBe("/home/dev::project");
  });

  test("does not resolve the home directory for non-home paths", () => {
    expect(
      resolveNormalizedUserPath("./project", {
        joinHomePath,
        resolveHomeDir: () => {
          throw new Error("home should not be resolved");
        },
      }),
    ).toBe("./project");
  });

  test("resolves bare home to the home directory", () => {
    expect(resolveUserPath("~", { homeDir: "/home/dev", joinHomePath })).toBe("/home/dev");
  });
});
