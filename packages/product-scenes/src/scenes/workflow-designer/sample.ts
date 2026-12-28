// The sample data of the workflow-designer scene: the custom workflow Ship a change of the
// Fieldnotes workspace, and the turn of the Workflow designer that adds a security review to it.
// Version 1 moves a task from Backlog to In progress with the Builder, to Human review when the
// Builder is done, and to Done with Approve. The designer adds the state Security review, creates
// the role Security reviewer, gives it a step, and routes the task through the review. The
// positions, the line routes, the problems, and the results of the calls are those of the product:
// the edit functions of packages/workflows, autoLayout of canvas-layout.ts, and routeLinks of
// edge-routes.ts. src/copied-workflow-designer.test.ts makes the same edits with the product and
// compares each value.
import type { NavEntry } from "../../replicas/shell/nav";
import type { StartupStep } from "../../replicas/studio/StartupProgress";
import type { WorkflowIcon } from "../../replicas/transcript/model";
import type { MovableTask } from "../../replicas/workflows/WorkflowDialogs";
import type {
  CanvasFrame,
  CanvasLine,
  CanvasState,
  LineRoute,
  Readiness,
} from "../../replicas/workflows/model";
import type { OutlineItem, OutlineTransition } from "../../replicas/workflows/OutlinePanel";
import { PROBLEMS_TEXT, toCheck } from "../../replicas/workflows/text";
import { call } from "../../sample/calls";
import type { Session } from "../../sample/sessions";
import { TASKS } from "../../sample/tasks";
import { taskId, WORKSPACE } from "../../sample/workspace";

/** The workflow: its name, its ID in the tool calls, and its published version. */
export const WORKFLOW = { id: "ship-a-change", name: "Ship a change", version: 1 } as const;

/** The states. The tones of In progress and Human review are those of the built-in states. */
const STATES = {
  open: { id: "open", label: "Backlog", tone: "neutral" },
  building: { id: "in_progress", label: "In progress", tone: "warning" },
  security: { id: "security_review", label: "Security review", tone: "review" },
  human: { id: "human_review", label: "Human review", tone: "approval" },
  closed: { id: "closed", label: "Done", tone: "success" },
} as const satisfies Record<string, CanvasState>;

/** The states after the edit, in the order of the board. */
export const STATE_LIST = [
  STATES.open,
  STATES.building,
  STATES.security,
  STATES.human,
  STATES.closed,
] as const;

/** The state that the agent adds. */
export const NEW_STATE = STATES.security;

/** The transitions after the edit, in the order of the definition, with the sender of each one. */
export const LINES = [
  { id: "start_builder", text: "Start Builder", triggered: true, sender: "builder" },
  { id: "builder_done", text: "Builder done", triggered: true, sender: "builder" },
  { id: "approve", text: "Approve", triggered: true, sender: "button" },
  { id: "review_passed", text: "Review passed", triggered: true, sender: "agent" },
  { id: "review_failed", text: "Review failed", triggered: true, sender: "agent" },
] as const satisfies readonly CanvasLine[];

/** The transitions that the agent adds, and the one that it sends to the new state. */
export const NEW_LINES = ["review_passed", "review_failed"] as const;
export const MOVED_LINE = "builder_done";

/** The route of the moved transition before and after the edit. */
export const OLD_ROUTE = "In progress → Human review";
export const NEW_ROUTE = "In progress → Security review";

/** The rows of the Transitions section after the edit. */
export const OUTLINE_TRANSITIONS = [
  { id: "start_builder", name: "Start Builder", route: "Backlog → In progress", triggered: true },
  {
    id: "builder_done",
    name: "Builder done",
    route: NEW_ROUTE,
    triggered: true,
  },
  { id: "approve", name: "Approve", route: "Human review → Done", triggered: true },
  {
    id: "review_passed",
    name: "Review passed",
    route: "Security review → Human review",
    triggered: true,
  },
  {
    id: "review_failed",
    name: "Review failed",
    route: "Security review → In progress",
    triggered: true,
  },
] as const satisfies readonly OutlineTransition[];

/** The roles and the steps after the edit. The agent adds the last one of each. */
export const ROLES = [
  { id: "build", name: "Builder" },
  { id: "security_reviewer", name: "Security reviewer" },
] as const satisfies readonly OutlineItem[];
export const STEPS = [
  { id: "build", name: "Build" },
  { id: "security_review", name: "Security review" },
] as const satisfies readonly OutlineItem[];

/** Start Builder and Approve. The visitor folded the section before. */
export const BUTTONS = 2;

/** The workflow takes features, tasks, and bugs. */
export const ISSUE_TYPES = 3;

/** The readiness line after each edit, as readiness.ts writes it. */
export const READINESS = {
  published: { level: null, title: PROBLEMS_TEXT.published, detail: PROBLEMS_TEXT.nextChange },
  warning: { level: "warning", title: toCheck(1), detail: null },
  ready: { level: null, title: PROBLEMS_TEXT.ready, detail: null },
} as const satisfies Record<string, Readiness>;

const START_BUILDER: LineRoute = {
  path: "M 120 68 L 120 188",
  label: { x: 126, y: 115, width: 155, height: 26 },
};

/**
 * The frames of the canvas, each in auto layout. `published` is version 1. `added` has the new
 * state, and Builder done goes around it. `routed` has the new transitions.
 */
export const FRAMES = {
  published: {
    positions: {
      open: { x: 0, y: 0 },
      in_progress: { x: 0, y: 188 },
      human_review: { x: 0, y: 376 },
      closed: { x: 0, y: 564 },
    },
    routes: {
      start_builder: START_BUILDER,
      builder_done: {
        path: "M 120 256 L 120 376",
        label: { x: 126, y: 303, width: 147, height: 26 },
      },
      approve: { path: "M 120 444 L 120 564", label: { x: 126, y: 491, width: 109, height: 26 } },
    },
    content: { x: 0, y: 0, width: 281, height: 632 },
  },
  added: {
    positions: {
      open: { x: 0, y: 0 },
      in_progress: { x: 0, y: 188 },
      security_review: { x: 0, y: 376 },
      human_review: { x: 0, y: 564 },
      closed: { x: 0, y: 752 },
    },
    routes: {
      start_builder: START_BUILDER,
      builder_done: {
        path: "M 120 256 L 120 268 Q 120 276 112 276 L -24 276 Q -32 276 -32 284 L -32 536 Q -32 544 -24 544 L 112 544 Q 120 544 120 552 L 120 564",
        label: { x: -185, y: 397, width: 147, height: 26 },
      },
      approve: { path: "M 120 632 L 120 752", label: { x: 126, y: 679, width: 109, height: 26 } },
    },
    content: { x: -185, y: 0, width: 466, height: 820 },
  },
  routed: {
    positions: {
      open: { x: 0, y: 0 },
      in_progress: { x: 0, y: 188 },
      security_review: { x: 0, y: 424 },
      human_review: { x: 0, y: 612 },
      closed: { x: 0, y: 800 },
    },
    routes: {
      start_builder: START_BUILDER,
      builder_done: {
        path: "M 120 256 L 120 424",
        label: { x: -33, y: 327, width: 147, height: 26 },
      },
      approve: { path: "M 120 680 L 120 800", label: { x: 126, y: 727, width: 109, height: 26 } },
      review_passed: {
        path: "M 120 492 L 120 612",
        label: { x: 126, y: 539, width: 155, height: 26 },
      },
      review_failed: {
        path: "M 160 424 L 160 256",
        label: { x: 166, y: 327, width: 155, height: 26 },
      },
    },
    content: { x: -33, y: 0, width: 354, height: 868 },
  },
} as const satisfies Record<string, CanvasFrame>;

/**
 * The size of the canvas in each layout of the view: the window of 1440 by 860 with the collapsed
 * sidebar and the right panel, the tablet stage without the sidebar, and the phone stage, where the
 * chat is under the canvas.
 */
export const CANVAS_SIZE = {
  wide: { width: 651, height: 765 },
  tablet: { width: 502, height: 791 },
  phone: { width: 468, height: 600 },
} as const;

/** The Workflow designer session: 41.6K of the 400K tokens after the turn. */
export const SESSION = {
  runtime: "codex",
  model: "gpt-6-astra",
  effort: "high",
  window: 400_000,
  used: 10.4,
} satisfies Session;

/** The context use when the agent starts to work, in percent of the window. */
export const CONTEXT_START = 6.2;

/** The sentence of the visitor. A session without a naming model takes it as its title. */
export const MESSAGE =
  "Add a security review before human review. If it fails, send the task back to the Builder.";

/** The time of the message, which takes the place of Sending… when the runtime has it. */
export const SENT_TIME = "10:24:12 AM";

/** The startup steps of a session in the current checkout of a workspace without a naming model. */
export const STARTUP_STEPS: readonly StartupStep[] = [
  { id: "checkout", label: "Use current checkout", details: true },
  { id: "prepare", label: "Start session", details: false },
  { id: "instruction", label: "Send first message", details: "completed" },
];

/** The agent reads the workflow before it changes it. */
export const READ_CALL = call("read-workflow", {
  tool: "tool",
  name: "Read Workflow",
  summary: WORKFLOW.id,
  duration: "24ms",
  time: "10:24:15 AM",
});

/** The agent tests the draft with a task that fails the review once and then passes. */
export const TEST_CALL = call("simulate", {
  tool: "tool",
  name: "Simulate Task",
  summary: WORKFLOW.id,
  duration: "31ms",
  time: "10:24:34 AM",
});

/** A card of a Workflow designer call that changes the draft or a role. */
type EditCard = {
  readonly id: string;
  readonly title: string;
  readonly icon: WorkflowIcon;
  /** The workflow of the call. Create Role changes no workflow. */
  readonly target?: string;
  readonly result: string;
  readonly duration: string;
  readonly time: string;
};

/** The edits of the agent, in their order. */
export const EDITS = {
  states: {
    id: "edit-states",
    title: "Edit States",
    icon: "states",
    target: WORKFLOW.id,
    result: "1 added · new order · 1 warning",
    duration: "42ms",
    time: "10:24:18 AM",
  },
  role: {
    id: "create-role",
    title: "Create Role",
    icon: "roles",
    result: "Security reviewer",
    duration: "28ms",
    time: "10:24:22 AM",
  },
  steps: {
    id: "edit-steps",
    title: "Edit Steps",
    icon: "steps",
    target: WORKFLOW.id,
    result: "4 added · 1 warning",
    duration: "39ms",
    time: "10:24:25 AM",
  },
  transitions: {
    id: "edit-transitions",
    title: "Edit Transitions",
    icon: "transitions",
    target: WORKFLOW.id,
    result: "2 added · 1 updated · no problems",
    duration: "44ms",
    time: "10:24:30 AM",
  },
} as const satisfies Record<string, EditCard>;

/** The time of the turn, and the final message of the agent. */
export const WORKED = "24s";
export const ANSWER =
  "A failed security review now sends the task back to the Builder. A simulated task takes both paths, and the draft is ready to publish.";

/** The session in the sidebar. */
export const ENTRY = {
  workspace: WORKSPACE,
  id: "workflow-designer",
  title: MESSAGE,
  runtime: SESSION.runtime,
} as const satisfies NavEntry;

/** The task on version 1 that the publication offers to move to version 2. */
export const MOVABLE_TASKS: readonly MovableTask[] = [
  {
    title: TASKS.n2r6.title,
    id: taskId("n2r6"),
    state: STATES.building.label,
    version: WORKFLOW.version,
  },
];
