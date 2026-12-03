import {
  PULL_REQUEST_LAUNCH_ID,
  TASK_CLOSED_STATE,
  TASK_OPEN_STATE,
  type AgentRoleDefinition,
  type TaskArtifactSummary,
  type WorkflowDocument,
  type WorkflowSimulationInputItem,
  type WorkflowSimulationResult,
  type WorkflowSimulationSnapshot,
  type WorkflowSimulationStepResult,
  type WorkflowSimulationTask,
} from "@openducktor/contracts";
import { WorkflowEvaluationError } from "../evaluate";
import { isPullRequestLaunch } from "../task-workflow/pull-request-launch";
import type { TaskCardFacts } from "../task-workflow/task-input";
import {
  agentEventDenial,
  checkArtifactVerdict,
  roleWritesArtifact,
  worktreeResetArtifacts,
} from "../task-workflow/task-rules";
import {
  createTaskWorkflow,
  type TaskEventDecision,
  type TaskEventDenial,
  type TaskWorkflow,
} from "../task-workflow/task-workflow";
import { collectCompileProblems } from "./checks";
import { promptTemplatesOfDocument } from "./documents";

export type WorkflowSimulationInput = WorkflowSimulationTask & {
  /** The draft, the document of a published version, or the built-in workflow document. */
  readonly document: WorkflowDocument;
  /** The host role catalog: built-in and custom roles. */
  readonly roles: readonly AgentRoleDefinition[];
};

/** The simulated task. A simulation never changes it; each input gives a new one. */
type SimulatedTask = { readonly task: TaskCardFacts; readonly hasPullRequest: boolean };

type StepReport = Omit<
  WorkflowSimulationStepResult,
  keyof WorkflowSimulationSnapshot | "input" | "outcome"
>;
type Applied =
  | { readonly outcome: "denied"; readonly reason: string }
  | { readonly outcome: "accepted"; readonly next: SimulatedTask; readonly report: StepReport };

const denied = (reason: string): Applied => ({ outcome: "denied", reason });

/** An accepted input that sends no transition. */
const accept = (next: SimulatedTask, report: StepReport) =>
  ({ outcome: "accepted", next, report }) as const;

/** The decision of an event, or the evaluation error of a workflow without a matching outcome. */
const decide = (
  workflow: TaskWorkflow,
  eventId: string,
  task: TaskCardFacts,
): TaskEventDecision | { readonly kind: "failed"; readonly message: string } => {
  try {
    return workflow.decide(eventId, task);
  } catch (error) {
    if (error instanceof WorkflowEvaluationError) return { kind: "failed", message: error.message };
    throw error;
  }
};

const denialReason = (
  workflow: TaskWorkflow,
  eventId: string,
  task: TaskCardFacts,
  denial: TaskEventDenial,
): string => {
  if (denial.guardMessage !== undefined)
    return `A guard of transition "${eventId}" denies it: ${denial.guardMessage}`;
  const sources = workflow.eventSourceStates(eventId);
  if (!sources.includes(task.status))
    return `Transition "${eventId}" does not start from "${task.status}". It starts from ${sources.map((id) => `"${id}"`).join(", ")}.`;
  if (task.status === TASK_CLOSED_STATE && workflow.isEventAvailable(eventId, task))
    return `Transition "${eventId}" cannot move a closed task.`;
  return `A guard of transition "${eventId}" denies it in "${task.status}".`;
};

/**
 * Sends an event to the task, as the host commits it. The host decides the event against the task
 * before the input, then a `worktree.reset` effect clears the review artifacts and the pull request.
 */
const sendEvent = (
  workflow: TaskWorkflow,
  current: SimulatedTask,
  eventId: string,
  artifactSummary: TaskArtifactSummary = current.task.artifactSummary,
): Applied => {
  const decision = decide(workflow, eventId, current.task);
  if (decision.kind === "failed") return denied(decision.message);
  if (decision.kind === "denied")
    return denied(denialReason(workflow, eventId, current.task, decision));
  const report: StepReport = { eventId };
  let task: TaskCardFacts = { ...current.task, artifactSummary };
  let { hasPullRequest } = current;
  if (decision.kind === "unchanged") {
    report.note = `Transition "${eventId}" keeps the task in "${decision.status}".`;
  } else {
    task = { ...task, status: decision.to };
    report.from = decision.from;
    if (decision.cause.signal !== undefined) report.signal = decision.cause.signal;
    const notification = workflow.stateNotification(decision.to, decision.cause.sourceRole);
    if (notification) {
      report.notification = {
        kind: notification.kind,
        title: notification.title,
        body: notification.body,
      };
      if (notification.preferredRole !== undefined)
        report.notification.preferredRole = notification.preferredRole;
    }
  }
  if (workflow.worktreeReset(eventId)) {
    const { codes, present: cleared } = worktreeResetArtifacts(workflow, task.artifactSummary);
    const summary = { ...task.artifactSummary };
    for (const code of codes) summary[code] = { present: false };
    task = { ...task, artifactSummary: summary };
    if (hasPullRequest) cleared.push(PULL_REQUEST_LAUNCH_ID);
    hasPullRequest = false;
    report.cleared = cleared;
  }
  return { outcome: "accepted", next: { task, hasPullRequest }, report };
};

const unavailableButton = (
  workflow: TaskWorkflow,
  actionId: string,
  task: TaskCardFacts,
): string => {
  const action = workflow.action(actionId);
  const eventId = action.kind === "event" || action.kind === "session" ? action.eventId : undefined;
  if (eventId !== undefined && !workflow.isEventAvailable(eventId, task)) {
    const decision = workflow.decide(eventId, task);
    if (decision.kind === "denied")
      return `Button "${actionId}" is unavailable. ${denialReason(workflow, eventId, task, decision)}`;
  }
  return `Button "${actionId}" is unavailable: its availability condition does not match in "${task.status}".`;
};

const pressButton = (workflow: TaskWorkflow, current: SimulatedTask, actionId: string): Applied => {
  const action = workflow.definition.actions.find(({ id }) => id === actionId);
  if (!action)
    return denied(
      `The workflow has no button "${actionId}". Use one of: ${workflow.definition.actions.map(({ id }) => id).join(", ")}.`,
    );
  if (!workflow.project(current.task).availableActions.includes(actionId))
    return denied(unavailableButton(workflow, actionId, current.task));
  switch (action.kind) {
    case "view":
      return accept(current, {
        note: `Button "${actionId}" opens a view. It does not move the task.`,
      });
    case "approval":
      return accept(current, {
        note: `Button "${actionId}" opens the approval. It does not move the task.`,
      });
    case "event": {
      const applied = sendEvent(workflow, current, action.eventId);
      if (applied.outcome === "denied") return applied;
      // The client selects the launch in the state that the transition gives.
      const launch = workflow.launchAfterEvent(
        action.eventId,
        current.task,
        action.launchActionIds ?? [],
      );
      if (launch !== null) applied.report.launchActionId = launch;
      return applied;
    }
    case "session": {
      const launch = workflow.actionLaunchAction(current.task, actionId);
      const startEvent = isPullRequestLaunch(launch)
        ? undefined
        : workflow.roleStartEvent(workflow.launchAction(launch).role);
      if (startEvent === undefined)
        return accept(current, {
          note: `Button "${actionId}" starts launch "${launch}". Its step has no start transition, so the task stays in "${current.task.status}".`,
          launchActionId: launch,
        });
      const applied = sendEvent(workflow, current, startEvent);
      if (applied.outcome === "denied")
        return denied(
          `Launch "${launch}" sends start transition "${startEvent}". ${applied.reason}`,
        );
      applied.report.launchActionId = launch;
      return applied;
    }
  }
};

const sendAgentEvent = (
  workflow: TaskWorkflow,
  current: SimulatedTask,
  input: Extract<WorkflowSimulationInputItem, { kind: "agent_event" }>,
): Applied => {
  const denial = agentEventDenial(workflow, input.eventId, input.roleId, input.note);
  switch (denial?.kind) {
    case undefined:
      return sendEvent(workflow, current, input.eventId);
    case "not_agent_event": {
      const agentEvents = workflow.definition.events
        .filter(({ agent }) => agent)
        .map(({ id }) => id);
      return denied(
        `Transition "${input.eventId}" is not an agent event. ${agentEvents.length > 0 ? `Agents can send: ${agentEvents.join(", ")}.` : "Agents cannot send any transition."}`,
      );
    }
    case "role_cannot_send":
      return denied(
        `Role "${denial.roleId}" cannot send "${input.eventId}". Roles that can send it: ${denial.roles.join(", ")}.`,
      );
    case "note_required":
      return denied(
        `"${input.eventId}" requires a note. Add a note that says why the agent sends it.`,
      );
  }
};

const saveArtifact = (
  workflow: TaskWorkflow,
  current: SimulatedTask,
  input: Extract<WorkflowSimulationInputItem, { kind: "artifact_save" }>,
): Applied => {
  const { artifactId, verdict, roleId } = input;
  const artifact = workflow.artifact(artifactId);
  if (!artifact)
    return denied(
      `The workflow has no artifact "${artifactId}". Use one of: ${workflow.definition.artifacts.map(({ id }) => id).join(", ") || "none"}.`,
    );
  if (roleId !== undefined && !roleWritesArtifact(workflow, roleId, artifactId))
    return denied(`Role "${roleId}" cannot write artifact "${artifactId}".`);
  const checked = checkArtifactVerdict(artifact, verdict, true);
  if (checked.kind === "document_has_no_verdicts")
    return denied(`Document "${artifactId}" has no verdicts. Save it without a verdict.`);
  if (checked.kind === "review_needs_one_verdict")
    return denied(
      `Save review "${artifactId}" with one verdict: ${checked.verdicts.join(" or ")}.`,
    );
  const artifactSummary: TaskArtifactSummary = {
    ...current.task.artifactSummary,
    [artifactId]: verdict === undefined ? { present: true } : { present: true, verdict },
  };
  const eventId = workflow.artifactSubmitEvent(artifactId, verdict);
  if (eventId === undefined)
    return accept(
      { ...current, task: { ...current.task, artifactSummary } },
      { note: `Saving "${artifactId}" sends no transition.` },
    );
  return sendEvent(workflow, current, eventId, artifactSummary);
};

const applyInput = (
  workflow: TaskWorkflow,
  current: SimulatedTask,
  input: WorkflowSimulationInputItem,
): Applied => {
  switch (input.kind) {
    case "button":
      return pressButton(workflow, current, input.actionId);
    case "agent_event":
      return sendAgentEvent(workflow, current, input);
    case "artifact_save":
      return saveArtifact(workflow, current, input);
  }
};

/**
 * The launch actions that the task can start now: the selected launch of each available agent
 * step, the Agent Studio launches, and the core pull request launch. The launch order of the
 * workflow comes first; other launches keep this order.
 */
const availableLaunches = (
  workflow: TaskWorkflow,
  { task, hasPullRequest }: SimulatedTask,
  workflowSteps: ReturnType<TaskWorkflow["project"]>["workflowSteps"],
): string[] => {
  const available = new Set(workflowSteps.filter((step) => step.available).map(({ id }) => id));
  const launches = new Set<string>();
  for (const step of workflow.definition.steps)
    if (step.kind === "agent" && available.has(step.id))
      launches.add(workflow.stepLaunchAction(task, step.id));
  for (const launch of workflow.surfaceLaunches({ ...task, workflowSteps }, "studio"))
    launches.add(launch.id);
  if (workflow.pullRequestLaunchAvailable(task)) launches.add(PULL_REQUEST_LAUNCH_ID);
  const order = workflow.launchOrder(task, hasPullRequest);
  const listed = [...launches];
  const rank = (id: string) => {
    const index = order.indexOf(id);
    return index >= 0 ? index : order.length + listed.indexOf(id);
  };
  return listed.sort((left, right) => rank(left) - rank(right));
};

const snapshotOf = (
  workflow: TaskWorkflow,
  simulated: SimulatedTask,
): WorkflowSimulationSnapshot => {
  const { task } = simulated;
  const projection = workflow.project(task);
  return {
    state: task.status,
    hasPullRequest: simulated.hasPullRequest,
    buttons: workflow.orderActions(task, projection.availableActions),
    launches: availableLaunches(workflow, simulated, projection.workflowSteps),
    artifacts: Object.fromEntries(
      Object.entries(task.artifactSummary).map(([id, { present, verdict }]) => [
        id,
        verdict === undefined ? { present } : { present, verdict },
      ]),
    ),
    workflowSteps: projection.workflowSteps.map(({ id, required, available, completed }) => ({
      id,
      required,
      available,
      completed,
    })),
  };
};

/**
 * Runs a task through a workflow document without the host: the task starts in `open` and takes
 * each input in order. The rules are the host rules: a button must be available, an agent event
 * needs an allowed role and its required note, and an artifact save needs a role that writes the
 * artifact and a matching verdict. A denied input changes nothing.
 */
export const simulateWorkflowTask = (input: WorkflowSimulationInput): WorkflowSimulationResult => {
  const { definition, sink } = collectCompileProblems(input.document, input.roles);
  // Only errors stop the document from compiling as a task workflow.
  const problems = sink.problems.filter(({ severity }) => severity === "error");
  if (problems.length > 0) return { outcome: "problems", problems };
  const workflow = createTaskWorkflow(
    definition,
    promptTemplatesOfDocument(input.document.prompts),
    input.roles,
  );
  if (!workflow.issueTypes.includes(input.issueType))
    return {
      outcome: "problems",
      problems: [
        {
          severity: "error",
          path: ["issueType"],
          message: `The workflow does not support issue type "${input.issueType}". Use one of: ${workflow.issueTypes.join(", ")}.`,
        },
      ],
    };
  let current: SimulatedTask = {
    task: {
      id: "simulated-task",
      status: TASK_OPEN_STATE,
      issueType: input.issueType,
      artifactSummary: workflow.emptyArtifactSummary(),
      workflow: workflow.reference,
    },
    hasPullRequest: input.hasPullRequest ?? false,
  };
  const initial = snapshotOf(workflow, current);
  const steps = input.inputs.map((item): WorkflowSimulationStepResult => {
    const applied = applyInput(workflow, current, item);
    if (applied.outcome === "denied")
      return {
        input: item,
        outcome: "denied",
        reason: applied.reason,
        ...snapshotOf(workflow, current),
      };
    current = applied.next;
    return {
      input: item,
      outcome: "accepted",
      ...applied.report,
      ...snapshotOf(workflow, current),
    };
  });
  return { outcome: "simulated", initial, steps };
};
