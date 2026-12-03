import { afterEach, describe, expect, test } from "bun:test";
import { BUILTIN_WORKFLOW_ID } from "@openducktor/workflows";
import { createWorkflowsBridgeHarness } from "./test-support/odt-workflows-harness";

const harnesses: Awaited<ReturnType<typeof createWorkflowsBridgeHarness>>[] = [];
afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.cleanup()));
});

/** A harness with one unpublished custom workflow. */
const setup = async () => {
  const harness = await createWorkflowsBridgeHarness();
  harnesses.push(harness);
  const { workflowId } = await harness.call("odt_create_workflow", { name: "Bug fix" });
  harness.libraryEvents.splice(0);
  return { ...harness, workflowId };
};

const emptySummary = { added: [], updated: [], renamed: [], removed: [], reordered: [] };

describe("openducktor_workflows draft edit tools", () => {
  test("odt_edit_workflow_states saves a batch, returns what it changed, and sends a draft event", async () => {
    const harness = await setup();
    const { workflowId } = harness;

    const result = await harness.call("odt_edit_workflow_states", {
      workflowId,
      add: [{ label: "Review" }],
    });

    expect(result).toEqual({
      ...emptySummary,
      workflowId,
      added: [{ part: "states", id: "review" }],
      problems: expect.any(Array),
    });
    expect(harness.libraryEvents).toEqual(["draft"]);
    const read = await harness.call("odt_read_workflow", { workflowId });
    expect(read.definition.states.map(({ id }) => id)).toEqual(["open", "review", "closed"]);
  });

  // Each tool reaches its own edit. The authoring tests own the summaries, and the library tests
  // own the failed edits that change nothing.
  test.each([
    {
      tool: "odt_edit_workflow_transitions",
      input: {
        add: [{ label: "Finish", from: ["open"], outcomes: [{ when: true, to: "closed" }] }],
      },
      added: { part: "transitions", id: "finish" },
    },
    {
      tool: "odt_edit_workflow_buttons",
      input: { add: [{ label: "Details", kind: "view", target: "task_details" }] },
      added: { part: "buttons", id: "details" },
    },
    {
      tool: "odt_edit_workflow_steps",
      input: { add: [{ label: "Write spec", kind: "agent", roleId: "spec" }] },
      added: { part: "steps", id: "write_spec" },
    },
    {
      tool: "odt_edit_workflow_artifacts",
      input: { add: [{ label: "Code review", kind: "review" }] },
      added: { part: "artifacts", id: "code_review" },
    },
    {
      tool: "odt_edit_workflow_roles",
      input: { bind: [{ roleId: "qa" }] },
      added: { part: "roles", id: "qa" },
    },
    {
      tool: "odt_edit_workflow_autopilot",
      input: { automations: { add: [{ id: "go", label: "Go" }] } },
      added: { part: "automations", id: "go" },
    },
  ] as const)("$tool saves its part of the draft", async ({ tool, input, added }) => {
    const harness = await setup();
    const result = await harness.call(tool, { workflowId: harness.workflowId, ...input });
    expect(result.added).toContainEqual(added);
    expect(harness.libraryEvents).toEqual(["draft"]);
  });

  test("a role that stays in use after unbind saves with an error that blocks publication", async () => {
    const harness = await setup();
    const { workflowId } = harness;
    await harness.call("odt_edit_workflow_steps", {
      workflowId,
      add: [{ label: "Write spec", kind: "agent", roleId: "spec" }],
    });

    const result = await harness.call("odt_edit_workflow_roles", { workflowId, unbind: ["spec"] });

    const errors = result.problems.filter(({ severity }) => severity === "error");
    expect(errors.length).toBeGreaterThan(0);
    expect(await harness.call("odt_publish_workflow", { workflowId })).toEqual({
      outcome: "problems",
      problems: result.problems,
    });
    expect((await harness.call("odt_read_workflow", { workflowId })).latestVersion).toBeNull();
  });

  test("odt_update_workflow renames an unpublished workflow, and keeps a published ID", async () => {
    const harness = await setup();
    const result = await harness.call("odt_update_workflow", {
      workflowId: harness.workflowId,
      name: "Hotfix",
      newWorkflowId: "hotfix",
    });
    expect(result).toMatchObject({
      workflowId: "hotfix",
      previousWorkflowId: harness.workflowId,
      name: "Hotfix",
      problems: expect.any(Array),
    });
    const listed = await harness.call("odt_list_workflows", {});
    expect(listed.workflows.map(({ id }) => id)).toEqual([BUILTIN_WORKFLOW_ID, "hotfix"]);

    await harness.call("odt_publish_workflow", { workflowId: "hotfix" });
    const failure = await harness.fail("odt_update_workflow", {
      workflowId: "hotfix",
      newWorkflowId: "hotfix-2",
    });
    expect(failure.message).toContain("has a published version, so its ID stays");
  });

  test("odt_edit_workflow_prompt adds a prompt", async () => {
    const harness = await setup();
    const { workflowId } = harness;
    expect(
      await harness.call("odt_edit_workflow_prompt", {
        workflowId,
        operation: "add",
        label: "Nudge",
        template: "Keep going.",
      }),
    ).toEqual({
      workflowId,
      outcome: "added",
      promptId: "messages.nudge",
      prompt: { id: "messages.nudge", purpose: "message", label: "Nudge", description: "" },
      problems: expect.any(Array),
    });
  });
});
