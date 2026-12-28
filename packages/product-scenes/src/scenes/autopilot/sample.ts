// The sample data of the Autopilot scene: the board of its static frame and its templates. The
// view renders the templates, and the timeline clones them by name.
import type { BoardData, CardActionsData } from "../../replicas/board/model";
import { type Notification, sessionNotification } from "../../replicas/vocabulary";
import { TASKS } from "../../sample/tasks";

/** The roles that Autopilot starts. Each one has its card templates and its notification. */
export type AutopilotRole = "planner" | "builder" | "qa";

/** The task that goes through the workflow. */
const TASK = TASKS.c7v2.title;

/** The board of the static frame: the last frame of the scene. */
export const BOARD: BoardData = {
  open: [{ name: "print", task: "e3k8", action: "Start Spec" }],
  in_progress: [
    {
      name: "tags",
      task: "g2s6",
      session: { role: "Builder", status: "Waiting input" },
      links: ["Spec", "Planner"],
    },
  ],
  human_review: [
    {
      name: "import",
      task: "c7v2",
      action: "Approve Task",
      pr: 58,
      links: ["Spec", "Planner", "Builder", "QA"],
    },
  ],
};

/** The buttons and the sessions that the cards of the board show during the scene. */
export const CARD_ACTIONS = {
  "builder-waiting": { session: { role: "Builder", status: "Waiting input" } },
  "start-planner": { action: "Start Planner" },
  "start-builder": { action: "Start Builder" },
  "request-qa": { action: "Request QA Review" },
  "address-qa": { action: "Address QA Feedbacks" },
  "spec-running": { session: { role: "Spec", status: "Running" } },
  "planner-starting": { session: { role: "Planner", status: "Starting" } },
  "planner-running": { session: { role: "Planner", status: "Running" } },
  // The task is in Ready for Dev until its Builder runs, and a planned feature has no other action
  // there.
  "builder-starting": { session: { role: "Builder", status: "Starting" }, menu: false },
  "fork-starting": { session: { role: "Builder", status: "Starting" } },
  "builder-running": { session: { role: "Builder", status: "Running" } },
  "qa-starting": { session: { role: "QA", status: "Starting" } },
  "qa-running": { session: { role: "QA", status: "Running" } },
  approve: { action: "Approve Task" },
} as const satisfies Record<string, CardActionsData> &
  Record<`${AutopilotRole}-${"starting" | "running"}`, CardActionsData>;

/** The notifications of the scene: a new session of each role, and a question of another task. */
export const TOASTS = {
  "toast-planner": sessionNotification("Planner", TASK),
  "toast-builder": sessionNotification("Builder", TASK),
  "toast-qa": sessionNotification("QA", TASK),
  "toast-question": sessionNotification(
    "Builder",
    TASKS.g2s6.title,
    "Two devices renamed the same tag. Which name should sync keep?",
  ),
} satisfies Record<string, Notification> & Record<`toast-${AutopilotRole}`, Notification>;

/** The QA verdict badge and the pull request badge of the task. */
export type AutopilotTemplate = keyof typeof CARD_ACTIONS | keyof typeof TOASTS | "rejected" | "pr";
