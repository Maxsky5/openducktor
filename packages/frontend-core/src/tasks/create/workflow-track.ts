import type { WorkflowIcon } from "@openducktor/contracts";
import {
  columnOrder,
  type TaskWorkflow,
  type WorkflowIssueTypeId as IssueType,
  workflowRoleIcon,
} from "@openducktor/workflows";
import { newTaskSteps } from "./new-task-steps";

/** One station of the track of a new task. */
export type WorkflowTrackStation = {
  readonly key: string;
  /** A column is a dot. An agent step is a ring, a step of the user a rounded square, and the end a check. */
  readonly kind: "column" | "agent" | "person" | "approval" | "end";
  /** The catalog icon of an agent step, or null for every other station. */
  readonly roleIcon: WorkflowIcon | null;
  readonly label: string;
  /** A new task of the type can skip the step. Only the screen reader text tells it. */
  readonly optional: boolean;
};

/** The track of a new task of a type in a workflow. */
export type WorkflowTrack = {
  readonly stations: readonly WorkflowTrackStation[];
  /** The track in words, for a screen reader: "Backlog, then Builder, then QA, then Done". */
  readonly text: string;
};

type Column = TaskWorkflow["definition"]["states"][number];

const columnStation = ({ id, label }: Column): WorkflowTrackStation => ({
  key: `column-${id}`,
  kind: "column",
  roleIcon: null,
  label: label || id,
  optional: false,
});

/**
 * The columns that a task of a workflow without steps moves through. From the first column, the
 * path takes the transition to the earliest column in board order that it has not passed, until no
 * transition is left. The last column closes the track, so the path stops before it.
 */
const columnPath = (workflow: TaskWorkflow, columns: readonly Column[]): Column[] => {
  const [first] = columns;
  const last = columns.at(-1);
  if (!first || !last) return [];
  const place = new Map(columns.map(({ id }, index) => [id, index]));
  const targets = new Map<string, number[]>();
  for (const event of workflow.definition.events)
    for (const from of event.from)
      for (const { to } of event.outcomes) {
        const target = to === null ? undefined : place.get(to);
        if (target !== undefined) targets.set(from, [...(targets.get(from) ?? []), target]);
      }
  const path = [first];
  const passed = new Set([0, columns.length - 1]);
  for (let next = 0; ;) {
    const ahead = (targets.get(columns[next]!.id) ?? []).filter((index) => !passed.has(index));
    if (ahead.length === 0) return path;
    next = Math.min(...ahead);
    passed.add(next);
    path.push(columns[next]!);
  }
};

/**
 * The stations of a new task: the first column, each step, the approval of the user, and the last
 * column. A workflow without steps shows the columns that its transitions move the task through.
 */
export const workflowTrack = (workflow: TaskWorkflow, issueType: IssueType): WorkflowTrack => {
  const columns = columnOrder(workflow.definition.states).map(({ state }) => state);
  const steps = newTaskSteps(workflow, issueType);
  const stations: WorkflowTrackStation[] =
    steps.length > 0
      ? [
          ...columns.slice(0, 1).map(columnStation),
          ...steps.map((step): WorkflowTrackStation =>
            step.roleId === null
              ? {
                  key: step.id,
                  kind: "person",
                  roleIcon: null,
                  label: step.label,
                  optional: step.optional,
                }
              : {
                  key: step.id,
                  kind: "agent",
                  roleIcon: workflowRoleIcon(workflow, step.roleId) ?? null,
                  label: step.label,
                  optional: step.optional,
                },
          ),
        ]
      : columnPath(workflow, columns).map(columnStation);
  if (workflow.approvalAction)
    stations.push({
      key: "approval",
      kind: "approval",
      roleIcon: null,
      label: "You approve",
      optional: false,
    });
  stations.push({
    key: "end",
    kind: "end",
    roleIcon: null,
    label: columns.at(-1)?.label || "Done",
    optional: false,
  });
  return {
    stations,
    text: stations
      .map(({ label, optional }) => (optional ? `${label} (optional)` : label))
      .join(", then "),
  };
};
