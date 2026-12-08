import { describe, expect, test } from "bun:test";
import type { RepoAction } from "./config-schemas";
import { effectiveRepoActions, withLocalAction } from "./shared-repo-actions";
import { parseSharedSettingKey, sharedSettingKey } from "./shared-setting-key-schemas";
import { sharedSettingConfigValue, withSharedSettingFileValue } from "./shared-setting-values";

const action = (id: string, name = id): RepoAction => ({
  id,
  icon: "play",
  name,
  command: `run ${id}`,
  runOnWorktreeCreate: false,
  waitBeforeAgentStart: false,
});

describe("effectiveRepoActions", () => {
  const local = { items: [action("b", "Local b"), action("own")], defaultActionId: "own" };

  test("puts the repository actions first, then the local actions that the repository lacks", () => {
    expect(effectiveRepoActions(local, [action("a"), action("b")], () => false)).toEqual({
      items: [action("a"), action("b"), action("own")],
      defaultActionId: "own",
    });
  });

  test("a local action replaces a repository action only with its override", () => {
    const { items } = effectiveRepoActions(local, [action("a"), action("b")], (id) => id === "b");
    expect(items.map(({ name }) => name)).toEqual(["a", "Local b", "own"]);
  });

  test("the local default can name a repository action", () => {
    expect(
      effectiveRepoActions({ ...local, defaultActionId: "a" }, [action("a")], () => false)
        .defaultActionId,
    ).toBe("a");
  });

  test("the first action is the default when the local default names no action", () => {
    for (const defaultActionId of [null, "gone"])
      expect(
        effectiveRepoActions({ items: [], defaultActionId }, [action("a")], () => false),
      ).toEqual({ items: [action("a")], defaultActionId: "a" });
  });
});

describe("withLocalAction", () => {
  test("keeps the default when an action is added or changed", () => {
    const added = withLocalAction({ items: [], defaultActionId: "repository" }, "a", action("a"));
    expect(added).toEqual({ items: [action("a")], defaultActionId: "repository" });
    expect(withLocalAction(added, "a", action("a", "Renamed"))).toEqual({
      items: [action("a", "Renamed")],
      defaultActionId: "repository",
    });
  });

  test("clears the default when its action is deleted", () => {
    const two = { items: [action("a"), action("b")], defaultActionId: "a" };
    expect(withLocalAction(two, "b", undefined)).toEqual({
      items: [action("a")],
      defaultActionId: "a",
    });
    expect(withLocalAction(two, "a", undefined)).toEqual({
      items: [action("b")],
      defaultActionId: null,
    });
  });
});

describe("an action as a shared setting", () => {
  const target = { name: "actions", entry: "a" } as const;

  test("has a key of its own", () => {
    expect(parseSharedSettingKey(sharedSettingKey(target))).toEqual(target);
    expect(parseSharedSettingKey('["actions"]')).toBeNull();
  });

  test("is one item of the file list, and the last removal removes the list", () => {
    const file = withSharedSettingFileValue({ version: 1 }, "repo", target, action("a"));
    expect(file).toEqual({ version: 1, actions: [action("a")] });
    expect(withSharedSettingFileValue(file, "repo", target, undefined)).toEqual({ version: 1 });
  });

  test("reads one local action", () => {
    expect(
      sharedSettingConfigValue(
        {
          defaultTargetBranch: { branch: "main" },
          branchPrefix: "odt",
          actions: { items: [action("a")], defaultActionId: "a" },
          hooks: { beforeWorktreeRemoval: [] },
          worktreeCopyPaths: [],
          agentDefaults: {},
          promptOverrides: {},
          promptAppends: {},
        },
        target,
      ),
    ).toEqual(action("a"));
  });
});
