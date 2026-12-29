import { describe, expect, test } from "bun:test";
import path from "node:path";
import { createMachinePaths } from "./machine-paths-adapter";

describe("createMachinePaths", () => {
  test.each([
    ["Open Ducktor_v2", "open-ducktor-v2"],
    [".dotfiles", "dotfiles"],
    ["Café İstanbul", "caf-stanbul"],
    ["🦆🦆 duck", "duck"],
    ["日本語", "repo"],
    // The lower case of the Kelvin sign is the letter k.
    ["Project\u212Aelvin", "projectkelvin"],
  ])("names the worktree folder of the repository %p with the slug %p", (name, slug) => {
    const folder = createMachinePaths("/config").defaultRepoWorktreeBasePath(`/repos/${name}`);
    expect(path.dirname(folder)).toBe(path.join("/config", "worktrees"));
    expect(path.basename(folder)).toMatch(new RegExp(`^${slug}-[0-9a-f]{8}$`));
  });

  test("names the worktree folder of a repository at the root of the file system", () => {
    expect(createMachinePaths("/config").defaultRepoWorktreeBasePath("/")).toMatch(
      /repo-[0-9a-f]{8}$/,
    );
  });
});
