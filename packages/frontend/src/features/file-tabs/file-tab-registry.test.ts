import { expect, test } from "bun:test";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import { editFileTab, startFileTabSave } from "@/test-utils/file-tab-edits";
import { combinedLeavePolicy, createFileTabRegistry } from "./file-tab-registry";

const fileA = { rootPath: "/repo", relativePath: "a.ts" };
const fileB = { rootPath: "/repo", relativePath: "b.ts" };

test("a running save wins over unsaved edits, and unsaved edits over clean files", () => {
  expect(combinedLeavePolicy([{ leavePolicy: "allow" }, { leavePolicy: "confirm" }])).toBe(
    "confirm",
  );
  expect(combinedLeavePolicy([{ leavePolicy: "confirm" }, { leavePolicy: "defer" }])).toBe("defer");
  expect(combinedLeavePolicy([])).toBe("allow");
});

test("reads the policy and the draft of a tab from its editor state", () => {
  const registry = createFileTabRegistry();
  editFileTab(registry, "owner", fileA, "first draft");
  const state = registry.read("owner", taskExecutionSelectedFileKey(fileA));
  expect(state?.leavePolicy).toBe("confirm");
  expect(state?.draft?.contents).toBe("first draft");
  // The draft stays one object while it does not change, so a background copy can match it.
  expect(registry.read("owner", taskExecutionSelectedFileKey(fileA))?.draft).toBe(state?.draft);

  startFileTabSave(registry, "owner", fileA);
  expect(registry.read("owner", taskExecutionSelectedFileKey(fileA))?.leavePolicy).toBe("defer");
});

test("tells its listeners when a leave policy changes, not on each edit", () => {
  const registry = createFileTabRegistry();
  let calls = 0;
  registry.subscribe(() => {
    calls += 1;
  });
  editFileTab(registry, "owner", fileA, "one");
  expect(calls).toBe(1);
  editFileTab(registry, "owner", fileA, "two");
  editFileTab(registry, "owner", fileA, "three");
  expect(calls).toBe(1);
  expect(registry.hasUnsavedFiles("owner")).toBe(true);
  expect(registry.read("owner", taskExecutionSelectedFileKey(fileA))?.draft?.contents).toBe(
    "three",
  );

  startFileTabSave(registry, "owner", fileA);
  expect(calls).toBe(2);
});

test("lists the files of an owner, the last edited first", async () => {
  const registry = createFileTabRegistry();
  editFileTab(registry, "owner", fileA);
  await Bun.sleep(2);
  editFileTab(registry, "owner", fileB);
  editFileTab(registry, "other", fileA);

  expect(registry.states("owner").map((state) => state.file)).toEqual([fileB, fileA]);
});

test("a closed tab leaves, and a late change of its old editor does not bring it back", () => {
  const registry = createFileTabRegistry();
  editFileTab(registry, "owner", fileA);
  editFileTab(registry, "owner", fileB);
  const { store } = registry.editor("owner", fileB);
  registry.reportScroll("owner", taskExecutionSelectedFileKey(fileB), { top: 10, left: 0 });

  registry.retain("owner", new Set([taskExecutionSelectedFileKey(fileA)]));
  store.dispatch({ type: "edit", isDirty: true, contents: "late edit" });

  expect(registry.states("owner").map((state) => state.file)).toEqual([fileA]);
  expect(registry.readScroll("owner", taskExecutionSelectedFileKey(fileB))).toBeNull();
  expect(registry.editor("owner", fileB).store.get().session).toBeNull();
});

test("a discard drops the edits and counts one discard", () => {
  const registry = createFileTabRegistry();
  editFileTab(registry, "owner", fileA);

  registry.discard("owner", [taskExecutionSelectedFileKey(fileA)]);

  expect(registry.read("owner", taskExecutionSelectedFileKey(fileA))?.leavePolicy).toBe("allow");
  expect(registry.discardCount("owner")).toBe(1);
});
