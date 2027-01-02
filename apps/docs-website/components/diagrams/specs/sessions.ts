import {
  Bot,
  CalendarClock,
  CircleAlert,
  Computer,
  FolderGit2,
  Layers,
  MousePointerClick,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  UserCog,
  Wrench,
} from "lucide-react";
import { chainDiagram } from "../chain";

/**
 * How OpenDucktor picks the model of a new workflow session: your choice in the start dialog,
 * then the models of the repository, of the runner, and of all runners. With none of them, the
 * session cannot start.
 */
export const modelChoice = chainDiagram({
  name: "model-choice",
  label:
    "OpenDucktor uses the first model that is set: your choice in the start dialog, then the models of the repository, of the runner, and of all runners. At each level, the role model comes before the Default model. If none is set, select a model, or Autopilot cannot start the role.",
  steps: [
    { id: "choice", title: "Your choice", text: "In the start dialog", Icon: MousePointerClick },
    { id: "repository", title: "Repository", text: "Role, then Default model", Icon: FolderGit2 },
    { id: "runner", title: "Runner", text: "Role, then Default model", Icon: Server },
    { id: "all", title: "All runners", text: "Role, then Default model", Icon: Layers },
    {
      id: "none",
      title: "No model",
      text: "Select one to start",
      Icon: CircleAlert,
      tone: "system",
    },
  ],
  heights: { wide: 84, narrow: 72 },
  edge: { label: "If empty", still: true },
});

/**
 * The order in which the permission settings of a session apply: the native settings of the
 * harness, the OpenDucktor defaults, the role overrides, and last the workflow role limits.
 */
export const permissionOrder = chainDiagram({
  name: "permission-order",
  label:
    "The permission settings apply in this order: the native settings of your OpenCode, Claude Code, or Antigravity setup, then the defaults for every role, then the role overrides for one role, then the workflow role limits. The workflow role limits apply last and reject write requests from read-only roles, such as Spec, Planner, and QA.",
  steps: [
    {
      id: "native",
      title: "Native settings",
      text: "Your OpenCode, Claude Code, or Antigravity setup",
      Icon: Wrench,
    },
    { id: "defaults", title: "Defaults", text: "Every role", Icon: SlidersHorizontal },
    { id: "overrides", title: "Role overrides", text: "One role", Icon: UserCog },
    {
      id: "limits",
      title: "Workflow role limits",
      text: "Apply last. Reject write requests from read-only roles.",
      Icon: ShieldCheck,
      tone: "system",
    },
  ],
  heights: { wide: 104, narrow: 76 },
  edge: { still: true },
});

/** What OpenDucktor checks at each due time of a Routine, and the result when a check fails. */
export const routineRun = chainDiagram({
  name: "routine-run",
  label:
    "What happens at each due time of a Routine. First, the host and the runner must be available within 12 hours and before the next due time. Otherwise the run is Missed. Then no earlier session of the Routine may work or wait. Otherwise the run is Skipped. Last, the session starts and gets the prompt. The result is then Started, and otherwise Failed.",
  steps: [
    {
      id: "due",
      title: "Due time",
      text: "The schedule starts a check.",
      Icon: CalendarClock,
    },
    {
      id: "available",
      title: "Host and runner",
      text: "Not available in time: Missed.",
      Icon: Computer,
      tone: "system",
    },
    {
      id: "earlier",
      title: "Earlier session",
      text: "Still works or waits: Skipped.",
      Icon: CircleAlert,
      tone: "system",
    },
    {
      id: "start",
      title: "New session",
      text: "The agent gets the prompt: Started. Otherwise: Failed.",
      Icon: Bot,
      tone: "result",
    },
  ],
  heights: { wide: 108, narrow: 76 },
});
