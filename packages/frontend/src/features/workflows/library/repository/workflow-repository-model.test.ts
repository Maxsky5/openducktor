import { testWorkspaceRecordCheckouts } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import { createWorkspaceRecordFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  buildWorkflowRepositories,
  filterRepositoryStates,
  filterWorkflowRows,
  isChangedInRepository,
  sortRepositoryStates,
  standingOf,
  summarizeRepositories,
  workflowsToCompare,
  checkoutKey,
} from "./workflow-repository-model";
import {
  back,
  entries,
  front,
  invalidFile,
  published,
  ready,
  reviewVersions,
  validFile,
} from "./workflow-repository.test-support";

describe("workflow repository model", () => {
  test("tells a file of the latest version, of an earlier version, and of no version apart", () => {
    expect(standingOf("v3", published)).toEqual({ kind: "latest" });
    expect(standingOf("v1", published)).toEqual({ kind: "older", version: 1 });
    expect(standingOf("edited", published)).toEqual({ kind: "changed" });
  });

  test("states each workspace: saved and older, saved and changed, invalid", () => {
    const third = createWorkspaceRecordFixture({ workspaceId: "third", workspaceName: "Third" });
    const model = buildWorkflowRepositories({
      entries,
      repositories: [
        ready(front, [validFile("review", "v2")]),
        ready(back, [invalidFile("review")], "untrusted"),
        ready(third, [validFile("review", "edited")]),
      ],
      versionsByWorkflowId: reviewVersions,
    });
    const [inFront, inBack, inThird] = model.statesOf("review");
    expect(inFront!.copy).toMatchObject({ kind: "saved", standing: { kind: "older", version: 2 } });
    expect(inFront!.trusted).toBe(true);
    expect(inBack!.copy.kind).toBe("problem");
    expect(inBack!.trusted).toBe(false);
    expect(inThird!.copy).toMatchObject({ kind: "saved", standing: { kind: "changed" } });
    expect(isChangedInRepository(inThird!)).toBe(true);
    expect(isChangedInRepository(inFront!)).toBe(false);
    expect(summarizeRepositories(model.statesOf("review"))).toEqual({
      workspaces: [front, back, third],
      olderCount: 1,
      changedCount: 1,
      problemCount: 1,
      reading: false,
    });
  });

  test("does not call a file older or changed until its published versions read", () => {
    const repositories = [ready(front, [validFile("review")]), ready(back, [])];
    expect(workflowsToCompare(entries, repositories)).toEqual(["review"]);
    const model = buildWorkflowRepositories({
      entries,
      repositories,
      versionsByWorkflowId: new Map(),
    });
    expect(model.statesOf("review")[0]!.copy).toMatchObject({ kind: "saved", standing: null });
    expect(model.statesOf("review")[1]!.copy).toEqual({ kind: "absent" });
  });

  test("keeps reading and failed reviews apart, and says that a read is in progress", () => {
    const model = buildWorkflowRepositories({
      entries,
      repositories: [
        { workspace: front, read: { status: "pending" } },
        { workspace: back, read: { status: "error", message: "No checkout." } },
      ],
      versionsByWorkflowId: new Map(),
    });
    expect(model.statesOf("review").map(({ copy }) => copy)).toEqual([
      { kind: "reading" },
      { kind: "failed", message: "No checkout." },
    ]);
    expect(summarizeRepositories(model.statesOf("review")).reading).toBe(true);
  });

  test("lists the files without a library workflow as repository-only workflows", () => {
    const model = buildWorkflowRepositories({
      entries,
      repositories: [
        // The draft "idea", such as a workflow just added to the library, owns its file.
        ready(front, [validFile("teammate"), validFile("idea"), validFile("review")]),
        ready(back, [validFile("spec-plan-build")], "untrusted"),
      ],
      versionsByWorkflowId: new Map(),
    });
    expect(
      model.repositoryOnly.map(({ workspace, file, trusted }) => [
        workspace.workspaceId,
        file.path,
        trusted,
      ]),
    ).toEqual([
      ["front", ".openducktor/workflows/teammate.workflow.yaml", true],
      ["back", ".openducktor/workflows/spec-plan-build.workflow.yaml", false],
    ]);
    // The draft row stays under the filter of the workspace that has its file.
    expect(
      filterWorkflowRows({ entries, model, workspaceId: "front" }).entries.map(({ id }) => id),
    ).toEqual(["review", "idea"]);
    // The draft shows where its file is, but has no published version to compare the file with.
    expect(model.statesOf("idea").map(({ copy }) => copy)).toMatchObject([
      { kind: "saved", standing: null },
      { kind: "absent" },
    ]);
    expect(
      workflowsToCompare(entries, [ready(front, [validFile("idea"), validFile("review")])]),
    ).toEqual(["review"]);
  });

  test("filters the rows to the workflows of one repository", () => {
    const model = buildWorkflowRepositories({
      entries,
      repositories: [ready(front, [validFile("review")]), ready(back, [validFile("teammate")])],
      versionsByWorkflowId: new Map(),
    });
    const all = filterWorkflowRows({ entries, model, workspaceId: null });
    expect(all.entries).toEqual(entries);
    expect(all.repositoryOnly).toHaveLength(1);
    const inFront = filterWorkflowRows({ entries, model, workspaceId: "front" });
    expect(inFront.entries.map(({ id }) => id)).toEqual(["review"]);
    expect(inFront.repositoryOnly).toEqual([]);
    const inBack = filterWorkflowRows({ entries, model, workspaceId: "back" });
    expect(inBack.entries).toEqual([]);
    expect(inBack.repositoryOnly.map(({ file }) => file.path)).toEqual([
      ".openducktor/workflows/teammate.workflow.yaml",
    ]);
  });

  test("puts the repositories with the file first, and filters by name and path", () => {
    const alpha = createWorkspaceRecordFixture({
      workspaceId: "alpha",
      workspaceName: "alpha",
      checkouts: testWorkspaceRecordCheckouts("/work/web-app"),
    });
    const model = buildWorkflowRepositories({
      entries,
      repositories: [ready(alpha, []), ready(front, []), ready(back, [validFile("review")])],
      versionsByWorkflowId: new Map(),
    });
    const sorted = sortRepositoryStates(model.statesOf("review"));
    expect(sorted.map(({ workspace }) => workspace.workspaceId)).toEqual([
      "back",
      "alpha",
      "front",
    ]);
    const names = (query: string) =>
      filterRepositoryStates(sorted, query).map(({ workspace }) => workspace.workspaceId);
    expect(names("")).toEqual(["back", "alpha", "front"]);
    expect(names(" FRO ")).toEqual(["front"]);
    expect(names("web")).toEqual(["alpha"]);
    expect(names("nothing")).toEqual([]);
    // The order of the last Apply keeps a row in place while its write changes its file.
    expect(
      sortRepositoryStates(model.statesOf("review"), [checkoutKey(front), checkoutKey(back)]).map(
        ({ workspace }) => workspace.workspaceId,
      ),
    ).toEqual(["front", "back", "alpha"]);
  });
});
