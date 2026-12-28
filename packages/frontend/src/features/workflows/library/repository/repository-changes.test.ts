import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import { createWorkspaceRecordFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  changeOf,
  changeSummary,
  confirmationOf,
  countChanges,
  EMPTY_SELECTION,
  isChecked,
  isReplaced,
  losesRepositoryChanges,
  needsConfirmation,
  pendingChanges,
  toggleReplace,
  toggleRepository,
  withResults,
} from "./repository-changes";
import {
  buildWorkflowRepositories,
  lockReason,
  removeInput,
  saveInput,
  type RepositoryWorkflowFile,
  checkoutKey,
} from "./workflow-repository-model";
import {
  back,
  entries,
  front,
  invalidFile,
  ready,
  reviewVersions,
  validFile,
} from "./workflow-repository.test-support";

describe("repository changes", () => {
  test("chooses each checkout of one workspace independently", () => {
    const other = structuredClone(front);
    other.checkouts[0]!.runnerId = crypto.randomUUID();
    const model = buildWorkflowRepositories({
      entries,
      repositories: [ready(front, []), ready(other, [])],
      versionsByWorkflowId: new Map(),
    });
    const changes = pendingChanges(
      model.statesOf("review"),
      toggleRepository(EMPTY_SELECTION, checkoutKey(other), true),
    );
    expect(changes).toHaveLength(1);
    expect(saveInput("review", 2, changes[0]!.state)).toMatchObject({
      scope: { workspaceId: front.workspaceId },
      runnerId: other.checkouts[0]!.runnerId,
    });
  });
  test("saves a new file as absent, and replaces an invalid file by its revision", () => {
    const model = buildWorkflowRepositories({
      entries,
      repositories: [ready(front, []), ready(back, [invalidFile("review")])],
      versionsByWorkflowId: new Map(),
    });
    const [inFront, inBack] = model.statesOf("review");
    expect(changeOf(inFront!, true)?.kind).toBe("save");
    expect(changeOf(inBack!, true)?.kind).toBe("update");
    expect(saveInput("review", 2, inFront!)).toEqual({
      runnerId: TEST_RUNNER_ID,
      scope: { workspaceId: "front" },
      workflowId: "review",
      version: 2,
      destinationRevision: "absent",
    });
    expect(saveInput("review", 2, inBack!).destinationRevision).toBe("review-revision");
  });

  test("turns each check box into the change that makes its repository match", () => {
    const third = createWorkspaceRecordFixture({
      workspaceId: "third",
      workspaceName: "Third",
      checkouts: testWorkspaceRecordCheckouts("/third"),
    });
    const unreadable: RepositoryWorkflowFile = {
      state: "unreadable",
      path: ".openducktor/workflows/review.workflow.yaml",
      problem: { path: "review", message: "The file is too large.", nextAction: "Shrink it." },
    };
    const model = buildWorkflowRepositories({
      entries,
      repositories: [
        ready(front, [validFile("review", "v2")]),
        ready(back, [validFile("review", "v3")]),
        ready(third, [unreadable]),
      ],
      versionsByWorkflowId: reviewVersions,
    });
    const [older, current, locked] = model.statesOf("review");
    // A checked box keeps an older file only as an update to the latest version.
    expect(changeOf(older!, true)?.kind).toBe("update");
    expect(changeOf(current!, true)).toBeNull();
    const removal = changeOf(current!, false);
    expect(removal?.kind).toBe("remove");
    if (removal?.kind !== "remove") throw new Error("Expected a removal.");
    expect(removeInput(current!, removal.file)).toEqual({
      runnerId: TEST_RUNNER_ID,
      scope: { workspaceId: "back" },
      path: ".openducktor/workflows/review.workflow.yaml",
      expectedRevision: "v3",
    });
    // An unreadable file cannot change, and says why.
    expect(lockReason(locked!)).toBe("The file is too large. Shrink it.");
    expect(changeOf(locked!, false)).toBeNull();
    expect(lockReason(older!)).toBeNull();
  });

  test("lists the pending changes of a selection, and hides a change that a write did", () => {
    const model = buildWorkflowRepositories({
      entries,
      repositories: [ready(front, [validFile("review", "v2")]), ready(back, [])],
      versionsByWorkflowId: reviewVersions,
    });
    const states = model.statesOf("review");
    const [inFront, inBack] = states;
    expect(isChecked(EMPTY_SELECTION, inFront!)).toBe(true);
    expect(isChecked(EMPTY_SELECTION, inBack!)).toBe(false);
    expect(pendingChanges(states, EMPTY_SELECTION).map(({ kind }) => kind)).toEqual(["update"]);

    const toggled = toggleRepository(
      toggleRepository(EMPTY_SELECTION, checkoutKey(front), false),
      checkoutKey(back),
      true,
    );
    const changes = pendingChanges(states, toggled);
    expect(changes.map(({ kind }) => kind)).toEqual(["remove", "save"]);
    expect(changeSummary(countChanges(changes))).toBe("Save in 1 · Remove 1");

    // While the reviews read again, a done write is not pending. A failed write stays pending.
    const written = withResults(toggled, [
      [checkoutKey(front), { status: "done", kind: "remove" }],
      [checkoutKey(back), { status: "failed", kind: "save", message: "Locked." }],
    ]);
    expect(pendingChanges(states, written).map(({ kind }) => kind)).toEqual(["save"]);
    // A new choice forgets the result of the last write.
    const again = toggleRepository(written, checkoutKey(front), true);
    expect(again.results.has(checkoutKey(front))).toBe(false);
    expect(pendingChanges(states, again).map(({ kind }) => kind)).toEqual(["update", "save"]);
  });

  test("summarizes the changes in the order save, update, replace, remove", () => {
    expect(changeSummary({ save: 0, update: 0, replace: 0, remove: 0 })).toBe("No changes");
    expect(changeSummary({ save: 2, update: 1, replace: 1, remove: 1 })).toBe(
      "Save in 2 · Update 1 · Replace 1 · Remove 1",
    );
    expect(changeSummary({ save: 0, update: 3, replace: 0, remove: 0 })).toBe("Update 3");
  });

  test("keeps a checked changed file unless the user replaces it", () => {
    const model = buildWorkflowRepositories({
      entries,
      repositories: [ready(front, [validFile("review", "edited")]), ready(back, [])],
      versionsByWorkflowId: reviewVersions,
    });
    const states = model.statesOf("review");
    const [changed] = states;
    expect(changeOf(changed!, true)).toBeNull();
    expect(pendingChanges(states, EMPTY_SELECTION)).toEqual([]);

    const replacing = toggleReplace(EMPTY_SELECTION, checkoutKey(front), true);
    expect(isReplaced(replacing, changed!)).toBe(true);
    const changes = pendingChanges(states, replacing);
    expect(changes.map(({ kind }) => kind)).toEqual(["replace"]);
    expect(changeSummary(countChanges(changes))).toBe("Replace 1");
    expect(needsConfirmation(changes)).toBe(true);
    expect(losesRepositoryChanges(changes[0]!)).toBe(true);
    // A replacement writes over the revision that the review read.
    expect(saveInput("review", 3, changed!).destinationRevision).toBe("edited");
    // Overwrite turns off again.
    expect(pendingChanges(states, toggleReplace(replacing, checkoutKey(front), false))).toEqual([]);
  });

  test("confirms a removal and a replacement, and names the repositories that lose changes", () => {
    const third = createWorkspaceRecordFixture({ workspaceId: "third", workspaceName: "Third" });
    const model = buildWorkflowRepositories({
      entries,
      repositories: [
        ready(front, [validFile("review", "edited")]),
        ready(back, [validFile("review", "v3")]),
        ready(third, [validFile("review", "teammate")]),
      ],
      versionsByWorkflowId: reviewVersions,
    });
    const states = model.statesOf("review");
    // A save or an update needs no confirmation.
    expect(needsConfirmation([{ kind: "save", state: states[1]! }])).toBe(false);
    const selection = toggleRepository(
      toggleRepository(
        toggleReplace(EMPTY_SELECTION, checkoutKey(front), true),
        checkoutKey(back),
        false,
      ),
      checkoutKey(third),
      false,
    );
    const changes = pendingChanges(states, selection);
    expect(changes.map(({ kind }) => kind)).toEqual(["replace", "remove", "remove"]);
    expect(changes.map(losesRepositoryChanges)).toEqual([true, false, true]);
    expect(confirmationOf(changes)).toEqual({
      removedFrom: ["Back", "Third"],
      replacedIn: ["Front"],
      lostIn: ["Front", "Third"],
      saveCount: 0,
      updateCount: 0,
    });
  });
});
