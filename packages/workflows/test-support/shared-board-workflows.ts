import {
  agentRoleDefinitionSchema,
  TASK_OPEN_STATE,
  taskCardSchema,
  type TaskCard,
  type WorkflowBoardDefinition,
  type AgentRoleDefinition,
  type WorkflowDefinition,
} from "@openducktor/contracts";
import { createTaskWorkflow, type TaskWorkflow } from "../src/task-workflow/task-workflow";
import { resolveWorkflowTaskCards, type ResolvedTaskCard } from "../src/task-workflow-view";
import {
  resolveWorkspaceBoard,
  taskWorkflowDescriptor,
  workflowReferenceKey,
} from "../src/workflow-catalog";

/** The catalog form of the roles that the workflows bind, once each, in first-use order. */
export const workflowRoleCatalog = (
  workflows: readonly TaskWorkflow[],
): readonly AgentRoleDefinition[] => {
  const roles = new Map<string, AgentRoleDefinition>();
  for (const workflow of workflows)
    for (const { id } of workflow.roles) {
      const role = workflow.catalogRole(id);
      if (role && !roles.has(id))
        roles.set(id, agentRoleDefinitionSchema.parse(structuredClone(role)));
    }
  return [...roles.values()];
};

const publishingWorkflow = (prefix: "alpha" | "beta") => {
  const writer = `${prefix}_writer`;
  const editor = `${prefix}_editor`;
  const draft = `${prefix}_draft`;
  const review = `${prefix}_review`;
  const work = `${prefix}_work`;
  const hold = `${prefix}_hold`;
  const approval = `${prefix}_approval`;
  const active = ["open", work, hold, "shared_review", approval];
  const move = (to: string) => [{ when: true, to }];
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    id: prefix,
    revision: 1,
    label: `${prefix} publishing`,
    facts: [],
    issueTypes: [
      { id: "feature", label: "Article", icon: "feature" },
      { id: "bug", label: "Fix", icon: "bug" },
    ],
    roles: [
      { id: writer, writes: [draft] },
      { id: editor, writes: [review] },
    ],
    pullRequestRoles: [writer],
    artifacts: [
      { id: draft, label: `${prefix} Draft`, kind: "document", saveEventId: `${prefix}_submit` },
      {
        id: review,
        label: `${prefix} Review`,
        kind: "review",
        verdicts: [
          { id: "accept", label: "Accepted", passes: true, eventId: `${prefix}_accept` },
          { id: "revise", label: "Revise", passes: false, eventId: `${prefix}_revise` },
        ],
      },
    ],
    states: [
      { id: "open", label: "Backlog" },
      { id: work, label: "Writing", studioRole: writer },
      { id: hold, label: "Paused", studioRole: writer },
      {
        id: "shared_review",
        label: "Review",
        tone: "review",
        studioRole: editor,
        notification: {
          kind: `workflow.${prefix}.review`,
          defaultSetting: { enabled: true, target: "in_app", sound: "none" },
          label: `${prefix} review`,
          description: `Review a ${prefix} draft.`,
          title: `${prefix} review`,
          body: `Review the ${prefix} draft.`,
          status: "Draft ready for review.",
          route: "agent_studio",
          role: editor,
        },
      },
      { id: approval, label: "Approval" },
      { id: "closed", label: "Published", tone: "success" },
    ],
    steps: [
      {
        id: `${prefix}_write`,
        label: `${prefix} Writer`,
        kind: "agent",
        roleId: writer,
        startEventId: `${prefix}_start`,
        inputs: [],
        outputs: [draft],
        requiredWhen: true,
        availableWhen: { stateIn: active },
        completedWhen: { artifact: draft, present: true },
        launchActions: [
          {
            id: `${prefix}_write_start`,
            label: `${prefix} Write`,
            startModes: ["fresh"],
            defaultStartMode: "fresh",
            template: { kind: "kickoff", id: `messages.write_start` },
            targetBranch: true,
          },
          {
            id: `${prefix}_write_revise`,
            label: `${prefix} Revise`,
            startModes: ["fresh", "reuse", "fork"],
            defaultStartMode: "reuse",
            template: { kind: "kickoff", id: `messages.write_revise` },
            context: "human_feedback",
            selectWhen: { artifact: review, verdict: "revise" },
          },
        ],
      },
      {
        id: `${prefix}_edit`,
        label: `${prefix} Editor`,
        kind: "agent",
        roleId: editor,
        inputs: [draft],
        outputs: [review],
        requiredWhen: true,
        availableWhen: { stateIn: ["shared_review", approval] },
        completedWhen: { artifact: review, verdict: "accept" },
        launchActions: [
          {
            id: `${prefix}_edit_review`,
            label: `${prefix} Review draft`,
            startModes: prefix === "alpha" ? ["fresh", "reuse"] : ["fresh"],
            defaultStartMode: "fresh",
            template: { kind: "kickoff", id: `messages.edit_review` },
          },
        ],
      },
      {
        id: `${prefix}_signoff`,
        label: `${prefix} sign-off`,
        kind: "human",
        inputs: [review],
        outputs: [],
        requiredWhen: true,
        availableWhen: { stateIn: [approval] },
        completedWhen: { stateIn: ["closed"] },
      },
    ],
    actions: [
      {
        id: `${prefix}_start_write`,
        label: `${prefix} Write`,
        kind: "session",
        stepId: `${prefix}_write`,
        launchActionIds: [`${prefix}_write_start`, `${prefix}_write_revise`],
        availableWhen: { stateIn: ["open", work, hold] },
      },
      {
        id: `${prefix}_request_review`,
        label: `${prefix} Review`,
        kind: "session",
        stepId: `${prefix}_edit`,
        launchActionIds: [`${prefix}_edit_review`],
        availableWhen: { stateIn: ["shared_review"] },
      },
      {
        id: `${prefix}_hold`,
        label: `${prefix} Hold`,
        kind: "event",
        eventId: `${prefix}_hold`,
        availableWhen: { stateIn: [prefix === "alpha" ? "shared_review" : approval] },
      },
      {
        id: `${prefix}_approve`,
        label: `${prefix} Approve`,
        kind: "event",
        eventId: `${prefix}_approve`,
        availableWhen: { stateIn: [approval] },
      },
    ],
    events: [
      {
        id: `${prefix}_start`,
        from: ["open", work, hold],
        guards: [],
        outcomes: move(work),
      },
      { id: `${prefix}_submit`, from: active, guards: [], outcomes: move("shared_review") },
      { id: `${prefix}_accept`, from: ["shared_review"], guards: [], outcomes: move(approval) },
      { id: `${prefix}_revise`, from: ["shared_review"], guards: [], outcomes: move(work) },
      { id: `${prefix}_hold`, from: ["shared_review", approval], guards: [], outcomes: move(hold) },
      {
        id: `${prefix}_approve`,
        from: [approval],
        guards: [
          {
            id: "accepted",
            when: { artifact: review, verdict: "accept" },
            message: "Accept the review first.",
          },
        ],
        outcomes: move("closed"),
      },
    ],
    signals: [],
    automations: [],
    actionOrder: [],
    actionPriority: [],
    launchOrder: [],
  };
  const templates = [
    {
      id: "workflow.rules",
      purpose: "system" as const,
      builtinVersion: 1,
      template: `${prefix} rules.`,
    },
    {
      id: "workflow.tool_rules",
      purpose: "system" as const,
      builtinVersion: 1,
      template: `Tools:\n{{role.allowedTools}}`,
    },
    {
      id: "workflow.task_context",
      purpose: "system" as const,
      builtinVersion: 1,
      template: `${prefix} task {{task.id}}: {{task.title}}`,
    },
    {
      id: "workflow.read_only_rejection",
      purpose: "permission" as const,
      builtinVersion: 1,
      template: `${prefix}: the {{role}} cannot change files.`,
    },
  ];
  const systemPrompt = (role: string) => ({
    builtinVersion: 1,
    template: `${prefix}: work on {{task.id}} as {{role}}.`,
    label: `${role} base`,
    description: "",
  });
  const roles: AgentRoleDefinition[] = [
    {
      id: writer,
      label: `${prefix} Writer`,
      tools: ["odt_read_task", "odt_read_task_artifacts", "odt_set_task_artifact"],
      workspaceAccess: "write",
      runtimeScopes: ["build"],
      systemPrompt: systemPrompt(writer),
    },
    {
      id: editor,
      label: `${prefix} Editor`,
      tools: ["odt_read_task", "odt_read_task_artifacts", "odt_set_task_artifact"],
      workspaceAccess: "read",
      runtimeScopes: ["workspace"],
      systemPrompt: systemPrompt(editor),
    },
  ];
  const kickoffs = ["write_start", "write_revise", "edit_review", "pull_request"].map((action) => ({
    id: `messages.${action}`,
    purpose: "kickoff" as const,
    builtinVersion: 1,
    template: `${prefix}: ${action} for {{task.id}}.`,
  }));
  return createTaskWorkflow(definition, [...templates, ...kickoffs], roles);
};

/**
 * Two injected workflows share the core states and Review, with their own roles, artifacts, and
 * actions.
 */
export const createSharedBoardWorkflows = () => {
  const alpha = publishingWorkflow("alpha");
  const beta = publishingWorkflow("beta");
  const workflows = [alpha, beta];
  const board = resolveWorkspaceBoard(workflows.map((workflow) => ({ workflow, latest: true })));
  return {
    alpha,
    beta,
    workflows,
    board,
    catalog: {
      hostInstanceId: "mixed-host",
      roles: [...workflowRoleCatalog(workflows)],
      workflows: workflows.map((workflow) => taskWorkflowDescriptor(workflow)),
    },
  };
};

/** A host projection joined to its compiled workflow and explicit shared board. */
export const createWorkflowTaskCardFixture = (
  workflow: TaskWorkflow,
  board: WorkflowBoardDefinition,
  overrides: Partial<TaskCard> = {},
): ResolvedTaskCard => {
  const record = {
    id: "task-1",
    title: "Task",
    description: "",
    priority: 2,
    issueType: workflow.issueTypes[0]!,
    status: TASK_OPEN_STATE,
    labels: [],
    removeWorktreeOnClose: null,
    pendingRunnerId: null,
    runnerId: null,
    artifactSummary: workflow.emptyArtifactSummary(),
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-02T00:00:00.000Z",
    ...overrides,
  };
  const card = taskCardSchema.parse({ ...record, ...workflow.project(record), ...overrides });
  return resolveWorkflowTaskCards(
    {
      hostInstanceId: "fixture-host",
      roles: workflowRoleCatalog([workflow]),
      workflows: new Map([[workflowReferenceKey(workflow.reference), workflow]]),
    },
    {
      hostInstanceId: "fixture-host",
      board,
      workflows: [workflow.reference],
      newTaskWorkflows: [workflow.reference],
      newTaskWorkflow: workflow.reference,
    },
    [card],
  )[0]!;
};
