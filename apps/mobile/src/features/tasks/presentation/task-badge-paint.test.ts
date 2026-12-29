import { specPlanBuildWorkflow } from "@openducktor/workflows";

import { describe, expect, test } from "bun:test";
import { issueTypePaint, pullRequestPaint } from "./task-badge-paint";

describe("task badge paint", () => {
  test("uses the desktop icons for the issue types", () => {
    expect(
      issueTypePaint(
        specPlanBuildWorkflow.definition.issueTypes.find(({ id }) => id === "feature")!,
      ),
    ).toEqual({ label: "Feature", icon: "sparkles" });
    expect(
      issueTypePaint(specPlanBuildWorkflow.definition.issueTypes.find(({ id }) => id === "bug")!),
    ).toEqual({ label: "Bug", icon: "bug" });
    expect(
      issueTypePaint(specPlanBuildWorkflow.definition.issueTypes.find(({ id }) => id === "task")!)
        .icon,
    ).toBe("square-check");
  });

  test("names a pull request and its state", () => {
    expect(pullRequestPaint({ number: 42, state: "merged" })).toEqual({
      label: "PR #42",
      stateLabel: "Merged",
      icon: "git-merge",
    });
    expect(pullRequestPaint({ number: 7, state: "closed_unmerged" }).icon).toBe(
      "git-pull-request-closed",
    );
  });
});
