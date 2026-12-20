import {
  type WorkflowTrackStation,
  workflowTrack,
} from "@openducktor/frontend-core/tasks/create/workflow-track";
import type { TaskWorkflow, WorkflowIssueTypeId as IssueType } from "@openducktor/workflows";
import { Check, type LucideIcon, User, UserCheck } from "lucide-react";
import { roleIconForHint } from "@/lib/agent-role-presentation";

export type Station = {
  readonly key: string;
  /** A column is a dot. An agent step is a ring, and a step of the user a rounded square. */
  readonly kind: "column" | "agent" | "person" | "end";
  readonly Icon: LucideIcon | null;
  readonly label: string;
  /** A new task of the type can skip the step. Only the screen reader text tells it. */
  readonly optional: boolean;
};

/** The track of a new task of a type in a workflow, built once for its card. */
export type WorkflowTrackModel = {
  readonly stations: readonly Station[];
  /** The track in words, for a screen reader: "Backlog, then Builder, then QA, then Done". */
  readonly text: string;
};

type StationIcon = Pick<Station, "kind" | "Icon">;

const stationIcon = (station: WorkflowTrackStation): StationIcon => {
  switch (station.kind) {
    case "column":
      return { kind: "column", Icon: null };
    case "agent":
      return { kind: "agent", Icon: roleIconForHint(station.roleIcon ?? undefined) };
    case "person":
      return { kind: "person", Icon: User };
    case "approval":
      return { kind: "person", Icon: UserCheck };
    case "end":
      return { kind: "end", Icon: Check };
  }
};

/** The track of a new task of a type in a workflow, with the Lucide icon of each station. */
export const workflowTrackModel = (
  workflow: TaskWorkflow,
  issueType: IssueType,
): WorkflowTrackModel => {
  const track = workflowTrack(workflow, issueType);
  return {
    text: track.text,
    stations: track.stations.map((station) => ({
      key: station.key,
      ...stationIcon(station),
      label: station.label,
      optional: station.optional,
    })),
  };
};
