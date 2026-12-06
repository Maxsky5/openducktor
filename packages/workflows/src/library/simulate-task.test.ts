import { describe, expect, test } from "bun:test";
import {
  workflowSimulationResultSchema,
  type WorkflowSimulationInputItem,
  type WorkflowSimulationSnapshot,
  type WorkflowSimulationStepResult,
} from "@openducktor/contracts";
import {
  reviewTaskDocument as reviewDocument,
  reviewTaskRoles,
} from "../../test-support/review-task-workflow";
import { simulateWorkflowTask, type WorkflowSimulationInput } from "./simulate-task";

const simulate = (
  inputs: WorkflowSimulationInputItem[],
  options: Partial<WorkflowSimulationInput> = {},
) => {
  const result = simulateWorkflowTask({
    document: reviewDocument(),
    roles: reviewTaskRoles,
    issueType: "feature",
    inputs,
    ...options,
  });
  // The host sends the result through the strict tool result schema.
  expect(workflowSimulationResultSchema.parse(result)).toEqual(result);
  return result;
};

const simulatedSteps = (
  inputs: WorkflowSimulationInputItem[],
  options: Partial<WorkflowSimulationInput> = {},
): WorkflowSimulationStepResult[] => {
  const result = simulate(inputs, options);
  if (result.outcome !== "simulated")
    throw new Error(`Unexpected problems: ${JSON.stringify(result)}`);
  return result.steps;
};

const snapshotOf = ({
  state,
  hasPullRequest,
  buttons,
  launches,
  artifacts,
  workflowSteps,
}: WorkflowSimulationSnapshot): WorkflowSimulationSnapshot => ({
  state,
  hasPullRequest,
  buttons,
  launches,
  artifacts,
  workflowSteps,
});

const button = (actionId: string): WorkflowSimulationInputItem => ({ kind: "button", actionId });
const save = (
  artifactId: string,
  roleId?: string,
  verdict?: string,
): WorkflowSimulationInputItem => {
  const input: WorkflowSimulationInputItem = { kind: "artifact_save", artifactId };
  if (roleId !== undefined) input.roleId = roleId;
  if (verdict !== undefined) input.verdict = verdict;
  return input;
};

/** Writes and accepts a draft, so the task waits in `approval`. */
const toApproval = [
  button("start_write"),
  save("draft", "writer"),
  save("review", "editor", "accept"),
];

describe("simulateWorkflowTask", () => {
  test("a task starts in open with no artifacts and the buttons and launches of open", () => {
    const result = simulate([]);
    expect(result).toEqual({
      outcome: "simulated",
      initial: {
        state: "open",
        hasPullRequest: false,
        buttons: ["start_write"],
        launches: ["write_start"],
        artifacts: { draft: { present: false }, review: { present: false } },
        workflowSteps: [
          { id: "write", required: true, available: true, completed: false },
          { id: "edit", required: true, available: false, completed: false },
        ],
      },
      steps: [],
    });
  });

  test("a session button sends the start transition of its step", () => {
    const [step] = simulatedSteps([button("start_write")]);
    expect(step).toMatchObject({
      outcome: "accepted",
      eventId: "start-writing",
      from: "open",
      state: "writing",
      launchActionId: "write_start",
    });
  });

  test("a session button of a step without a start transition does not move the task", () => {
    const steps = simulatedSteps([button("start_write"), save("draft"), button("request_review")]);
    expect(steps[2]).toMatchObject({
      outcome: "accepted",
      state: "reviewing",
      launchActionId: "edit_review",
      note: 'Button "request_review" starts launch "edit_review". Its step has no start transition, so the task stays in "reviewing".',
    });
    expect(steps[2]?.eventId).toBeUndefined();
  });

  test("an artifact save sends its transition with its signal and notification", () => {
    const steps = simulatedSteps(toApproval);
    expect(steps[1]).toMatchObject({
      outcome: "accepted",
      eventId: "submit-draft",
      from: "writing",
      state: "reviewing",
      signal: "draftSubmitted",
      notification: {
        kind: "workflow.reviewing",
        title: "Ready for review",
        body: "Review the draft.",
        preferredRole: "editor",
      },
      artifacts: { draft: { present: true }, review: { present: false } },
    });
    expect(steps[2]).toMatchObject({
      eventId: "accept-review",
      state: "approval",
      signal: "reviewAccepted",
      artifacts: { draft: { present: true }, review: { present: true, verdict: "accept" } },
      workflowSteps: [
        { id: "write", completed: true },
        { id: "edit", completed: true },
      ],
    });
  });

  test("an artifact save without a transition only stores the artifact", () => {
    const document = reviewDocument();
    const draft = document.definition.artifacts.find(({ id }) => id === "draft");
    if (draft?.kind !== "document") throw new Error("The review workflow has no draft document.");
    delete draft.saveEventId;
    const [step] = simulatedSteps([save("draft")], { document });
    expect(step).toMatchObject({
      outcome: "accepted",
      state: "open",
      note: 'Saving "draft" sends no transition.',
      artifacts: { draft: { present: true } },
    });
  });

  test.each([
    {
      name: "a role that does not write the artifact",
      input: save("draft", "editor"),
      reason: 'Role "editor" cannot write artifact "draft".',
    },
    {
      name: "a verdict on a document",
      input: save("draft", undefined, "accept"),
      reason: 'Document "draft" has no verdicts. Save it without a verdict.',
    },
    {
      name: "a review without a verdict",
      input: save("review", "editor"),
      reason: 'Save review "review" with one verdict: accept or revise.',
    },
    {
      name: "an unknown artifact",
      input: save("notes"),
      reason: 'The workflow has no artifact "notes". Use one of: draft, review.',
    },
    {
      name: "an agent event without its required note",
      input: { kind: "agent_event", eventId: "pause-writing", roleId: "writer" },
      reason: '"pause-writing" requires a note. Add a note that says why the agent sends it.',
    },
    {
      name: "an agent event from a role that cannot send it",
      input: { kind: "agent_event", eventId: "resume-writing", roleId: "editor" },
      reason: 'Role "editor" cannot send "resume-writing". Roles that can send it: writer.',
    },
    {
      name: "a transition that agents cannot send",
      input: { kind: "agent_event", eventId: "hold" },
      reason:
        'Transition "hold" is not an agent event. Agents can send: finish-writing, pause-writing, resume-writing.',
    },
    {
      name: "an agent event that a guard denies",
      input: { kind: "agent_event", eventId: "finish-writing", roleId: "writer" },
      reason: 'A guard of transition "finish-writing" denies it: Save the draft first',
    },
    {
      name: "a button that is not available",
      input: button("request_review"),
      reason:
        'Button "request_review" is unavailable: its availability condition does not match in "writing".',
    },
    {
      name: "an unknown button",
      input: button("publish"),
      reason:
        'The workflow has no button "publish". Use one of: start_write, request_review, approve, request_rewrite, drop_review, hold.',
    },
  ] satisfies { name: string; input: WorkflowSimulationInputItem; reason: string }[])(
    "a denied input changes nothing: $name",
    ({ input, reason }) => {
      const steps = simulatedSteps([button("start_write"), input]);
      const [before, denied] = steps;
      if (!before || !denied) throw new Error("The simulation returned too few steps.");
      expect(denied).toMatchObject({ input, outcome: "denied", reason });
      expect(snapshotOf(denied)).toEqual(snapshotOf(before));
    },
  );

  test("an agent event with an allowed role and its note moves the task", () => {
    const [, step] = simulatedSteps([
      button("start_write"),
      { kind: "agent_event", eventId: "pause-writing", roleId: "writer", note: "Waiting." },
    ]);
    expect(step).toMatchObject({ outcome: "accepted", eventId: "pause-writing", state: "paused" });
  });

  test("a button whose transition does not start from the task state names the source states", () => {
    const document = reviewDocument();
    const hold = document.definition.actions.find(({ id }) => id === "hold");
    if (!hold) throw new Error("The review workflow has no hold button.");
    hold.availableWhen = true;
    const result = simulate([button("hold")], { document });
    if (result.outcome !== "simulated") throw new Error("The workflow did not compile.");
    expect(result.initial.buttons).not.toContain("hold");
    expect(result.steps[0]).toMatchObject({
      outcome: "denied",
      reason:
        'Button "hold" is unavailable. Transition "hold" does not start from "open". It starts from "reviewing", "approval".',
    });
  });

  test("view and approval buttons do not move the task", () => {
    const document = reviewDocument();
    document.definition.actions.push({
      id: "details",
      kind: "view",
      label: "Details",
      availableWhen: true,
    });
    const steps = simulatedSteps([...toApproval, button("details"), button("approve")], {
      document,
    });
    expect(steps[3]).toMatchObject({
      outcome: "accepted",
      state: "approval",
      note: 'Button "details" opens a view. It does not move the task.',
    });
    expect(steps[4]).toMatchObject({
      outcome: "accepted",
      state: "approval",
      note: 'Button "approve" opens the approval. It does not move the task.',
    });
  });

  test("an event button reports the launch that follows its transition", () => {
    const steps = simulatedSteps([...toApproval, button("request_rewrite")]);
    expect(steps[3]).toMatchObject({
      outcome: "accepted",
      eventId: "request-rewrite",
      from: "approval",
      state: "writing",
      launchActionId: "write_feedback",
    });
  });

  test("a worktree.reset transition clears the review artifacts and the pull request", () => {
    const steps = simulatedSteps([...toApproval, button("drop_review")], { hasPullRequest: true });
    expect(steps[2]?.hasPullRequest).toBe(true);
    expect(steps[3]).toMatchObject({
      outcome: "accepted",
      eventId: "drop-review",
      state: "writing",
      cleared: ["review", "pull_request"],
      hasPullRequest: false,
      artifacts: { draft: { present: true }, review: { present: false } },
    });
  });

  test("the launch order rule of the pull request presence orders the launches", () => {
    const document = reviewDocument();
    document.definition.launchOrder = [{ when: true, pullRequest: true, order: ["pull_request"] }];
    const lastLaunches = (hasPullRequest: boolean) =>
      simulatedSteps(toApproval, { document, hasPullRequest }).at(-1)?.launches;
    expect(lastLaunches(false)).toEqual(["write_start", "edit_review", "pull_request"]);
    expect(lastLaunches(true)).toEqual(["pull_request", "write_start", "edit_review"]);
  });

  test("a transition without a matching outcome denies the input with the evaluation error", () => {
    const document = reviewDocument();
    const hold = document.definition.events.find(({ id }) => id === "hold");
    if (!hold) throw new Error("The review workflow has no hold transition.");
    hold.outcomes = [{ when: { stateIn: ["reviewing"] }, to: "paused" }];
    const steps = simulatedSteps([...toApproval, button("hold")], { document });
    expect(steps[3]).toMatchObject({ outcome: "denied", state: "approval" });
    expect(steps[3]?.reason).toContain('no matching outcome for event "hold"');
  });

  test("a workflow that does not compile returns its errors and runs nothing", () => {
    const document = reviewDocument();
    document.definition.roles = document.definition.roles.filter(({ id }) => id !== "editor");
    const result = simulate([button("start_write")], { document });
    expect(result.outcome).toBe("problems");
    if (result.outcome !== "problems") return;
    expect(result.problems.length).toBeGreaterThan(0);
    expect(result.problems.every(({ severity }) => severity === "error")).toBe(true);
  });

  test("an issue type that the workflow does not support returns a problem", () => {
    expect(simulate([], { issueType: "task" })).toEqual({
      outcome: "problems",
      problems: [
        {
          severity: "error",
          path: ["issueType"],
          message: 'The workflow does not support issue type "task". Use one of: feature, bug.',
        },
      ],
    });
  });
});
