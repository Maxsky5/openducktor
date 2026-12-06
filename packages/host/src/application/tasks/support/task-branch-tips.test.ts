import { describe, expect, test } from "bun:test";
import type { GitRefTip } from "../../../ports/git-port";
import { relatedTaskBranchTips, taskCheckout } from "./task-branch-tips";

const settings = { join: (...parts: string[]) => parts.join("/") };
const tip = (name: string, worktreePath: string | null = null): GitRefTip => ({
  ref: `refs/heads/${name}`,
  oid: "0".repeat(40),
  treeOid: "1".repeat(40),
  worktreePath,
});

const checkout = (branchClaims: string[]) =>
  taskCheckout(settings, "/worktrees", { id: "task-1", branchClaims }, "main");

describe("relatedTaskBranchTips", () => {
  const tips = [
    tip("odt/task-1-old"),
    tip("team/task-1-new"),
    tip("feat/model-name"),
    tip("feat/checked-out", "/worktrees/task-1"),
    tip("main"),
    tip("odt/task-2"),
  ];

  test("a claim keeps a branch after the prefix changes, and other tasks keep theirs", () => {
    const names = relatedTaskBranchTips(
      tips,
      "team",
      checkout(["odt/task-1-old", "feat/model-name"]),
    )
      .map(({ ref }) => ref.replace("refs/heads/", ""))
      .sort();
    expect(names).toEqual([
      "feat/checked-out",
      "feat/model-name",
      "odt/task-1-old",
      "team/task-1-new",
    ]);
  });

  test("the target branch is never a task branch, even when a claim names it", () => {
    const names = relatedTaskBranchTips(tips, "odt", checkout(["main"])).map(({ ref }) => ref);
    expect(names).not.toContain("refs/heads/main");
  });
});
