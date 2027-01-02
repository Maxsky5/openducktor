import { expect, test } from "bun:test";
import { NO_PROJECT_WORKSPACE_ID, type HostEventEnvelope } from "@openducktor/contracts";
import { workspaceRecordFixture } from "../../host/src/test-support/workspace-record-fixture";
import { hideNoProject, isNoProjectEvent, isNoProjectInput } from "./no-project-projection";

const noProject = workspaceRecordFixture({
  workspaceId: NO_PROJECT_WORKSPACE_ID,
  workspaceName: "No project",
  checkouts: [],
});
const repository = (workspaceId: string, isActive = false) =>
  workspaceRecordFixture({ workspaceId, isActive });

test("an older client gets no No project workspace, and another workspace is active for it", () => {
  expect(hideNoProject("workspace_list", [noProject, repository("a"), repository("b")])).toEqual([
    repository("a", true),
    repository("b"),
  ]);
  const inactive = { ...noProject, isActive: false };
  const selected = [repository("a"), repository("b", true)];
  expect(hideNoProject("workspace_reorder", [inactive, ...selected])).toEqual(selected);
  expect(hideNoProject("workspace_list", [noProject])).toEqual([]);
  const catalog = {
    catalogRevision: 3,
    openWorkspaces: [noProject, repository("a")],
    closedWorkspaces: [],
    incompleteRemovals: [],
  };
  expect(hideNoProject("workspace_catalog_get", catalog)).toEqual({
    ...catalog,
    openWorkspaces: [repository("a", true)],
  });
});

test("an event of a No project session is hidden, and an event of a repository is not", () => {
  const event = (workspaceId: string): HostEventEnvelope => ({
    channel: "openducktor://runner-transfers-updated",
    payload: { workspaceId, revision: 1, moves: [] },
  });
  expect(isNoProjectEvent(event(NO_PROJECT_WORKSPACE_ID))).toBe(true);
  expect(isNoProjectEvent(event("a"))).toBe(false);
});

test("a No project workspace ID is found at any depth of a command input", () => {
  const workspaceId = NO_PROJECT_WORKSPACE_ID;
  expect(isNoProjectInput({ workspaceId })).toBe(true);
  expect(isNoProjectInput({ refs: [{ ref: { workspaceId } }] })).toBe(true);
  expect(isNoProjectInput({ workspaceId: "a", query: workspaceId, limit: null })).toBe(false);
});
