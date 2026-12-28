import { expect, test } from "bun:test";
import { Effect } from "effect";
import { withStartupProgress } from "./session-startup-progress";
import { recordStartupProgress } from "./test-support/startup-progress-recording";
import { planWorktreeSetup } from "./worktree-setup-plan";

test("a named branch plans the naming step and every setup step in one snapshot", () => {
  const { progress, snapshots } = recordStartupProgress();

  Effect.runSync(
    planWorktreeSetup({
      label: "Create task worktree",
      worktreePath: "/worktrees/task-1",
      branch: null,
      namingStep: { id: "naming", label: "Generate branch name" },
      upstreamRemote: "origin",
      repoConfig: { worktreeCopyPaths: [".env"], actions: { items: [], defaultActionId: null } },
    }).pipe(withStartupProgress(progress)),
  );

  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]?.steps.map(({ id, state, details }) => [id, state, details])).toEqual([
    ["naming", "running", []],
    ["checkout", "pending", ["/worktrees/task-1"]],
    ["upstream", "pending", ["origin"]],
    ["copies", "pending", [".env"]],
  ]);
});
