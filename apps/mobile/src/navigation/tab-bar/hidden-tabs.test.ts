import { NO_PROJECT_WORKSPACE_ID } from "@openducktor/contracts";
import { expect, test } from "bun:test";
import { isHiddenTab, replacementOfHiddenTab } from "./hidden-tabs";

const noProject = { workspaceId: NO_PROJECT_WORKSPACE_ID };
const repository = { workspaceId: "fieldnotes" };
const routes = ["(sessions)", "(tasks)", "(host)", "(settings)"].map((name) => ({
  name,
  key: `${name}-key`,
}));

test("only the Tasks tab hides, and only for No project", () => {
  const hidden = (workspace: typeof noProject | null) =>
    routes.filter(({ name }) => isHiddenTab(name, workspace)).map(({ name }) => name);
  expect(hidden(noProject)).toEqual(["(tasks)"]);
  expect(hidden(repository)).toEqual([]);
  expect(hidden(null)).toEqual([]);
});

test("Sessions replaces the open Tasks tab when it hides", () => {
  expect(replacementOfHiddenTab({ routes, index: 1 }, noProject)).toBe("(sessions)-key");
  expect(replacementOfHiddenTab({ routes, index: 2 }, noProject)).toBeNull();
  expect(replacementOfHiddenTab({ routes, index: 1 }, repository)).toBeNull();
});
