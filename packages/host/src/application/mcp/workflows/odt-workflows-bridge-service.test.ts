import { afterEach, describe, expect, test } from "bun:test";
import type { OdtCaller, WorkflowRoleInput } from "@openducktor/contracts";
import { BUILTIN_WORKFLOW_ID } from "@openducktor/workflows";
import { Effect } from "effect";
import {
  createWorkflowsBridgeHarness,
  DESIGNER_CALLER,
  workspaceSessionOwner,
} from "./test-support/odt-workflows-harness";

const harnesses: Awaited<ReturnType<typeof createWorkflowsBridgeHarness>>[] = [];
afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.cleanup()));
});

const setup = async () => {
  const harness = await createWorkflowsBridgeHarness();
  harnesses.push(harness);
  return harness;
};

const DESIGNER_SESSION_HINT = "needs a Workflow designer session";

const roleInput: Omit<WorkflowRoleInput, "id"> = {
  label: "Security reviewer",
  workspaceAccess: "read",
  tools: [],
  runtimeScopes: ["workspace"],
  instructions: "Check the security of the change.",
};

describe("openducktor_workflows bridge readiness", () => {
  test.each([
    { label: "a ready body with a caller", command: "ready", body: { caller: DESIGNER_CALLER } },
    { label: "a connected body with no caller", command: "connected", body: {} },
    {
      label: "a connected body with a session caller",
      command: "connected",
      body: { caller: DESIGNER_CALLER },
    },
  ] as const)("rejects $label", async ({ command, body }) => {
    const harness = await setup();
    const call =
      command === "ready"
        ? Effect.asVoid(harness.service.ready(body))
        : Effect.asVoid(harness.service.connected(body));
    const failure = await harness.run(Effect.flip(call));
    expect(failure.message).toContain(`Invalid odt_workflows_mcp_${command} body`);
  });
});

describe("openducktor_workflows caller check", () => {
  const otherCaller = (runtimeSessionId: string): OdtCaller => ({
    runtime: "codex",
    runtimeSessionId,
  });

  test.each([
    {
      name: "a task session",
      owner: (workspaceId: string) => ({
        workspaceId,
        kind: "task" as const,
        taskId: "task-1",
        role: "build",
        runtimeKind: "codex" as const,
        runtimeProfileId: "codex",
        externalSessionId: "task-thread",
      }),
      caller: otherCaller("task-thread"),
      reason: 'the build session of task "task-1"',
    },
    {
      name: "a Workspace Session without a role",
      owner: (workspaceId: string) =>
        workspaceSessionOwner(workspaceId, "plain-thread", { roleSnapshotId: null }),
      caller: otherCaller("plain-thread"),
      reason: "has no role",
    },
    {
      name: "a Workspace Session with a custom role",
      owner: (workspaceId: string) =>
        workspaceSessionOwner(workspaceId, "custom-thread", { roleSnapshotId: "reviewer" }),
      caller: otherCaller("custom-thread"),
      reason: 'has the role "reviewer"',
    },
    {
      name: "an unknown session",
      owner: null,
      caller: otherCaller("ghost-thread"),
      reason: "does not belong to a task or an active Workspace Session of this workspace",
    },
  ] satisfies {
    name: string;
    owner: ((workspaceId: string) => (typeof harnesses)[number]["owners"][number]) | null;
    caller: OdtCaller;
    reason: string;
  }[])("rejects $name and changes nothing", async ({ owner, caller, reason }) => {
    const harness = await setup();
    if (owner) harness.owners.push(owner(harness.workspaceId));

    const failure = await harness.fail("odt_create_workflow", { name: "Bug fix" }, caller);

    expect(failure.message).toContain(`odt_create_workflow ${DESIGNER_SESSION_HINT}.`);
    expect(failure.message).toContain(reason);
    expect(failure.message).toContain("Start a Workflow designer session");
    const { workflows } = await harness.run(harness.workflowLibrary.library());
    expect(workflows.map(({ id }) => id)).toEqual([BUILTIN_WORKFLOW_ID]);
    expect(harness.libraryEvents).toEqual([]);
  });
});

describe("openducktor_workflows one-time approvals of OpenCode", () => {
  const OPENCODE_CALLER = { runtime: "opencode", runtimeSessionId: "ses_designer" } as const;
  const approval = (workflowId: string) =>
    ({
      runtimeKind: "opencode",
      runtimeSessionId: OPENCODE_CALLER.runtimeSessionId,
      toolName: "odt_publish_workflow",
      input: { workflowId },
    }) as const;

  const setupOpenCode = async () => {
    const harness = await setup();
    harness.owners.push(
      workspaceSessionOwner(harness.workspaceId, OPENCODE_CALLER.runtimeSessionId, {
        runtimeKind: "opencode",
      }),
    );
    const invoke = (input: { workflowId: string }) =>
      harness.service.invoke("odt_publish_workflow", {
        ...input,
        workspaceId: harness.workspaceId,
        caller: OPENCODE_CALLER,
      });
    const { workflowId } = await harness.run(
      harness.service.invoke("odt_create_workflow", {
        name: "Bug fix",
        workspaceId: harness.workspaceId,
        caller: OPENCODE_CALLER,
      }),
    );
    return { harness, invoke, workflowId };
  };

  test("refuses an approval tool without a relayed approval and changes nothing", async () => {
    const { harness, invoke, workflowId } = await setupOpenCode();
    const events = [...harness.libraryEvents];

    const failure = await harness.run(Effect.flip(invoke({ workflowId })));

    expect(failure.message).toContain(
      "odt_publish_workflow ran without a one-time approval in OpenDucktor",
    );
    expect(failure.message).toContain("Remove the saved OpenCode permissions");
    expect(harness.libraryEvents).toEqual(events);
  });

  test("runs an approval tool once for each relayed approval", async () => {
    const { harness, invoke, workflowId } = await setupOpenCode();
    harness.designerApprovals.record(approval(workflowId));

    expect(await harness.run(invoke({ workflowId }))).toMatchObject({ version: 1 });
    await harness.run(
      harness.service.invoke("odt_edit_workflow_states", {
        workflowId,
        add: [{ label: "Review" }],
        workspaceId: harness.workspaceId,
        caller: OPENCODE_CALLER,
      }),
    );
    const failure = await harness.run(Effect.flip(invoke({ workflowId })));
    expect(failure.message).toContain("ran without a one-time approval");
  });
});

describe("openducktor_workflows input check", () => {
  test("a body without a caller fails with the input error and its issues", async () => {
    const harness = await setup();
    const failure = await harness.run(
      Effect.flip(
        harness.service.invoke("odt_read_workflow", {
          workflowId: BUILTIN_WORKFLOW_ID,
          workspaceId: harness.workspaceId,
        }),
      ),
    );
    expect(failure).toMatchObject({
      _tag: "OdtWorkflowsInputError",
      code: "ODT_TOOL_INPUT_INVALID",
      details: { toolName: "odt_read_workflow" },
      issues: [expect.objectContaining({ path: ["caller"] })],
    });
    expect(failure.message).toStartWith("Invalid arguments for tool odt_read_workflow: caller:");
  });

  test("a field that the tool does not take fails and changes nothing", async () => {
    const harness = await setup();
    const failure = await harness.fail("odt_create_workflow", { name: "Bug fix", color: "red" });
    expect(failure).toMatchObject({
      code: "ODT_TOOL_INPUT_INVALID",
      issues: [expect.objectContaining({ code: "unrecognized_keys" })],
    });
    expect(harness.libraryEvents).toEqual([]);
  });
});

describe("openducktor_workflows whole-workflow tools", () => {
  test("odt_list_workflows lists workflows, roles, the default, and the host workspaces", async () => {
    const harness = await setup();
    const { workflowId } = await harness.call("odt_create_workflow", { name: "Bug fix" });

    const listed = await harness.call("odt_list_workflows", {});

    expect(listed.workflows.map(({ id }) => id)).toEqual([BUILTIN_WORKFLOW_ID, workflowId]);
    expect(listed.workflows[1]).toMatchObject({
      name: "Bug fix",
      source: "custom",
      latestVersion: null,
      draft: { problemCount: expect.any(Number), warningCount: expect.any(Number) },
      availability: { mode: "all" },
    });
    expect(listed.roles.find(({ id }) => id === "build")).toEqual({
      id: "build",
      label: expect.any(String),
      source: "builtin",
      workspaceAccess: expect.any(String),
      workflowIds: [BUILTIN_WORKFLOW_ID],
    });
    expect(listed.workspaces).toEqual([{ workspaceId: harness.workspaceId, name: "Fair Nest" }]);
  });

  test("odt_read_workflow reads the draft, else a version, without prompt templates", async () => {
    const harness = await setup();
    const { workflowId } = await harness.call("odt_create_workflow", { name: "Bug fix" });

    const draft = await harness.call("odt_read_workflow", { workflowId });
    expect(draft).toMatchObject({
      workflowId,
      name: "Bug fix",
      source: "custom",
      kind: "draft",
      version: null,
      latestVersion: null,
      hasDraft: true,
      versions: [],
      problems: expect.any(Array),
    });
    expect(draft.definition.states.map(({ id }) => id)).toEqual(["open", "closed"]);
    expect(draft.prompts.length).toBeGreaterThan(0);
    for (const prompt of draft.prompts) expect(prompt).not.toHaveProperty("template");

    await harness.call("odt_publish_workflow", { workflowId });
    const published = await harness.call("odt_read_workflow", { workflowId });
    expect(published).toMatchObject({ kind: "version", version: 1, hasDraft: false });
    expect(published.versions.map(({ version }) => version)).toEqual([1]);

    await harness.call("odt_edit_workflow_states", { workflowId, add: [{ label: "Review" }] });
    expect(await harness.call("odt_read_workflow", { workflowId, version: 1 })).toMatchObject({
      kind: "version",
      version: 1,
      hasDraft: true,
    });
  });

  test("odt_read_workflow reads the built-in workflow and rejects a version of it", async () => {
    const harness = await setup();
    expect(
      await harness.call("odt_read_workflow", { workflowId: BUILTIN_WORKFLOW_ID }),
    ).toMatchObject({ source: "builtin", kind: "version", version: null, versions: [] });
    const failure = await harness.fail("odt_read_workflow", {
      workflowId: BUILTIN_WORKFLOW_ID,
      version: 1,
    });
    expect(failure.message).toContain("has no versions");
  });

  test("odt_create_workflow copies a workflow, and fails for an unknown source", async () => {
    const harness = await setup();
    const copy = await harness.call("odt_create_workflow", { from: BUILTIN_WORKFLOW_ID });
    expect(copy.name).toEndWith(" copy");
    expect(copy.problems).toEqual(expect.any(Array));
    const named = await harness.call("odt_create_workflow", {
      from: copy.workflowId,
      name: "Hotfix",
    });
    expect(named).toMatchObject({ workflowId: "hotfix", name: "Hotfix" });

    const failure = await harness.fail("odt_create_workflow", { from: "ghost" });
    expect(failure.message).toContain('Workflow "ghost" does not exist');
  });

  test("odt_discard_workflow_draft keeps a published workflow and deletes an unpublished one", async () => {
    const harness = await setup();
    const unpublished = await harness.call("odt_create_workflow", { name: "Draft only" });
    expect(
      await harness.call("odt_discard_workflow_draft", { workflowId: unpublished.workflowId }),
    ).toEqual({ workflowId: unpublished.workflowId, outcome: "deleted" });

    const { workflowId } = await harness.call("odt_create_workflow", { name: "Bug fix" });
    await harness.call("odt_publish_workflow", { workflowId });
    await harness.call("odt_edit_workflow_states", { workflowId, add: [{ label: "Review" }] });
    expect(await harness.call("odt_discard_workflow_draft", { workflowId })).toEqual({
      workflowId,
      outcome: "kept",
    });
  });

  test("odt_publish_workflow publishes the draft and moves the given open tasks", async () => {
    const harness = await setup();
    const { workflowId } = await harness.call("odt_create_workflow", { name: "Bug fix" });
    expect(await harness.call("odt_publish_workflow", { workflowId })).toEqual({
      outcome: "published",
      version: 1,
      movedCount: 0,
    });

    harness.insertTask("task-1", "open", workflowId, 1);
    await harness.call("odt_edit_workflow_states", { workflowId, add: [{ label: "Review" }] });
    expect(
      await harness.call("odt_publish_workflow", {
        workflowId,
        moveTasks: [{ workspaceId: harness.workspaceId, taskId: "task-1" }],
      }),
    ).toEqual({ outcome: "published", version: 2, movedCount: 1 });

    const failure = await harness.fail("odt_publish_workflow", { workflowId });
    expect(failure.message).toContain("has no draft");
  });

  test("odt_set_workflow_availability sets availability and the default in one call", async () => {
    const harness = await setup();
    const { workflowId } = await harness.call("odt_create_workflow", { name: "Bug fix" });
    await harness.call("odt_publish_workflow", { workflowId });
    const only = { mode: "only" as const, workspaceIds: [harness.workspaceId] };
    await harness.call("odt_set_workflow_availability", { workflowId, availability: only });

    expect(
      await harness.call("odt_set_workflow_availability", {
        workflowId,
        availability: { mode: "all" },
        makeDefault: true,
      }),
    ).toEqual({ workflowId, availability: { mode: "all" }, isDefault: true });
  });
});

describe("openducktor_workflows prompt and check tools", () => {
  test("odt_read_workflow_prompt reads the template and its placeholders", async () => {
    const harness = await setup();
    const [summary] = (await harness.call("odt_read_workflow", { workflowId: BUILTIN_WORKFLOW_ID }))
      .prompts;
    const read = await harness.call("odt_read_workflow_prompt", {
      workflowId: BUILTIN_WORKFLOW_ID,
      promptId: summary!.id,
    });
    expect(read).toMatchObject({ workflowId: BUILTIN_WORKFLOW_ID, version: null });
    expect(read.prompt).toEqual({ ...summary!, template: read.prompt.template });
    expect(read.prompt.template.length).toBeGreaterThan(0);
    expect(read.placeholders.length).toBeGreaterThan(0);

    const failure = await harness.fail("odt_read_workflow_prompt", {
      workflowId: BUILTIN_WORKFLOW_ID,
      promptId: "messages.ghost",
    });
    expect(failure.message).toContain('has no prompt "messages.ghost"');
  });

  test("odt_simulate_workflow_task runs inputs on a workflow without changes", async () => {
    const harness = await setup();
    const result = await harness.call("odt_simulate_workflow_task", {
      workflowId: BUILTIN_WORKFLOW_ID,
      issueType: "task",
      inputs: [{ kind: "button", actionId: "ghost" }],
    });
    expect(result).toMatchObject({
      outcome: "simulated",
      initial: { state: "open" },
      steps: [{ outcome: "denied", state: "open" }],
    });
    expect(harness.libraryEvents).toEqual([]);

    const failure = await harness.fail("odt_simulate_workflow_task", {
      workflowId: "ghost",
      issueType: "task",
      inputs: [],
    });
    expect(failure.message).toContain('Workflow "ghost" does not exist');
  });

  test("odt_compare_workflow_draft compares the draft with the latest version", async () => {
    const harness = await setup();
    const { workflowId } = await harness.call("odt_create_workflow", { name: "Bug fix" });
    expect(await harness.call("odt_compare_workflow_draft", { workflowId })).toEqual({
      workflowId,
      comparison: { outcome: "unpublished" },
      problems: expect.any(Array),
      taskMoves: [],
    });

    await harness.call("odt_publish_workflow", { workflowId });
    harness.insertTask("task-1", "open", workflowId, 1);
    await harness.call("odt_edit_workflow_states", { workflowId, add: [{ label: "Review" }] });
    const compared = await harness.call("odt_compare_workflow_draft", { workflowId });
    expect(compared.comparison).toMatchObject({
      outcome: "compared",
      version: 1,
      changes: [expect.objectContaining({ part: "states", added: ["review"] })],
    });
    expect(compared.taskMoves).toEqual([
      {
        workspaceId: harness.workspaceId,
        repoName: expect.any(String),
        tasks: [
          { taskId: "task-1", title: "Task task-1", status: "open", version: 1, blocked: null },
        ],
      },
    ]);
  });

  test("odt_compare_workflow_draft fails for the built-in workflow and without a draft", async () => {
    const harness = await setup();
    const builtin = await harness.fail("odt_compare_workflow_draft", {
      workflowId: BUILTIN_WORKFLOW_ID,
    });
    expect(builtin.message).toContain("is read-only");
    const { workflowId } = await harness.call("odt_create_workflow", { name: "Bug fix" });
    await harness.call("odt_publish_workflow", { workflowId });
    const noDraft = await harness.fail("odt_compare_workflow_draft", { workflowId });
    expect(noDraft.message).toContain("has no draft");
  });
});

describe("openducktor_workflows role tools", () => {
  test("odt_read_role reads a role with its bindings and impact", async () => {
    const harness = await setup();
    const read = await harness.call("odt_read_role", { roleId: "build" });
    expect(read).toMatchObject({
      role: { id: "build", source: "builtin", instructions: expect.any(String) },
      workflowIds: [BUILTIN_WORKFLOW_ID],
      impact: { workflows: [], runningSessions: 0 },
    });
    expect(read.role).not.toHaveProperty("systemPrompt");

    const failure = await harness.fail("odt_read_role", { roleId: "ghost" });
    expect(failure.message).toContain('Role "ghost" does not exist');
  });

  test("odt_create_role makes the ID from the label", async () => {
    const harness = await setup();
    expect(await harness.call("odt_create_role", roleInput)).toEqual({
      outcome: "saved",
      role: { ...roleInput, id: "security_reviewer" },
    });
  });

  test("odt_update_role changes the given fields only", async () => {
    const harness = await setup();
    await harness.call("odt_create_role", { ...roleInput, icon: "quality" });
    expect(
      await harness.call("odt_update_role", {
        roleId: "security_reviewer",
        label: "Security",
        icon: null,
      }),
    ).toEqual({
      outcome: "saved",
      role: { ...roleInput, id: "security_reviewer", label: "Security" },
    });
  });

  test("odt_delete_role deletes a custom role and refuses a built-in one", async () => {
    const harness = await setup();
    await harness.call("odt_create_role", roleInput);
    expect(await harness.call("odt_delete_role", { roleId: "security_reviewer" })).toEqual({
      roleId: "security_reviewer",
      outcome: "deleted",
    });

    const builtin = await harness.fail("odt_delete_role", { roleId: "build" });
    expect(builtin.message).toContain("cannot be deleted");
  });
});
