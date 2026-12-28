import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import type { RepoAction, SharedSettingName } from "@openducktor/contracts";
import { repoConfigFixture } from "../test-support/repo-config-fixture";
import { repoActionsOf, splitRepoActions } from "./repo-actions";

const action = (id: string): RepoAction => ({
  id,
  icon: "play",
  name: `Action ${id}`,
  command: "bun run dev",
  runOnWorktreeCreate: false,
  waitBeforeAgentStart: false,
});

describe("splitRepoActions", () => {
  test("puts the default action first and keeps the order of the others", () => {
    expect(
      splitRepoActions({ items: [action("a"), action("b"), action("c")], defaultActionId: "b" }),
    ).toEqual({
      kind: "ready",
      defaultAction: action("b"),
      otherActions: [action("a"), action("c")],
    });
  });

  test("reports an empty list", () => {
    expect(splitRepoActions({ items: [], defaultActionId: null })).toEqual({ kind: "empty" });
  });

  test("puts the first action first when the default names no action of the list", () => {
    for (const defaultActionId of [null, "gone"])
      expect(splitRepoActions({ items: [action("a"), action("b")], defaultActionId })).toEqual({
        kind: "ready",
        defaultAction: action("a"),
        otherActions: [action("b")],
      });
  });
});

const effective = (blockedNames: SharedSettingName[] | null) => ({
  ...repoConfigFixture({
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
    actions: { items: [action("test")], defaultActionId: "test" },
  }),
  blockedSharedSettings: blockedNames && {
    names: blockedNames,
    problem: {
      path: ".openducktor.json",
      message: ".openducktor.json is not valid JSON.",
      nextAction: "Fix the JSON syntax, then save the file.",
    },
  },
});

describe("repoActionsOf", () => {
  test("offers the actions when no shared file problem blocks them", () => {
    for (const blocked of [null, ["branchPrefix" as const]])
      expect(repoActionsOf(effective(blocked))).toEqual({
        kind: "ready",
        actions: { items: [action("test")], defaultActionId: "test" },
      });
  });

  test("gives the file problem when the shared file blocks the actions", () => {
    expect(repoActionsOf(effective(["actions"]))).toEqual({
      kind: "blocked",
      problem: ".openducktor.json is not valid JSON. Fix the JSON syntax, then save the file.",
    });
  });
});
