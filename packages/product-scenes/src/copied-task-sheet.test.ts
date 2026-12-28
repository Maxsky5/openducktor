import { expect, test } from "bun:test";
import { NEW_TASK_TONES, TASK_WORKFLOW } from "./replicas/tasks/TaskSheet";
import { TASKS } from "./sample/tasks";
import { MENU_TASK } from "./scenes/chat/sample";
import { importProduct } from "./test-support/product-source";

type Workflow = { definition: { label: string } };
type Task = { taskWorkflow: Workflow };
type RoleSession = { session: null; liveSession: "none"; waitingOnBackground: false };

// SAFETY: the test support of the workflows exports this fixture.
const { createTaskCardFixture } = await importProduct<{
  createTaskCardFixture: (overrides: { issueType: string; status: "open" }) => Task;
}>("packages/workflows/test-support/index.ts");
// SAFETY: workflow-rail.ts exports this function, and a missing export fails the test.
const { buildWorkflowRail } = await importProduct<{
  buildWorkflowRail: (task: Task, roleSession: () => RoleSession) => { state: { tone: string } }[];
}>("packages/frontend-core/src/tasks/presentation/workflow-rail.ts");
// SAFETY: workflow-version-label.ts exports this function, and a missing export fails the test.
const { workflowNameAndVersion } = await importProduct<{
  workflowNameAndVersion: (workflow: Workflow) => string;
}>("packages/frontend-core/src/tasks/presentation/workflow-version-label.ts");

test("the Workflow card of a new task has the name and the role lane of the app", () => {
  const task = createTaskCardFixture({ issueType: TASKS[MENU_TASK.id].kind, status: "open" });
  const rail = buildWorkflowRail(task, () => ({
    session: null,
    liveSession: "none",
    waitingOnBackground: false,
  }));
  expect(workflowNameAndVersion(task.taskWorkflow)).toBe(TASK_WORKFLOW);
  expect(rail.map(({ state }) => state.tone)).toEqual([...NEW_TASK_TONES]);
});
