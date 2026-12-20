import { describe, expect, test } from "bun:test";
import type { WorkflowTrack } from "@openducktor/frontend-core/tasks/create/workflow-track";
import { Check, User, UserCheck } from "lucide-react";
import { WORKFLOW_ICONS } from "@/lib/agent-role-presentation";
import { workflowTrackModel } from "./workflow-track-model";

describe("workflowTrackModel", () => {
  test("maps each station to its desktop kind, icon, label, and optional flag", () => {
    const track: WorkflowTrack = {
      text: "Backlog, then Triage, then Builder, then You approve, then Done",
      stations: [
        { key: "column-open", kind: "column", roleIcon: null, label: "Backlog", optional: false },
        { key: "triage", kind: "person", roleIcon: null, label: "Triage", optional: true },
        { key: "build", kind: "agent", roleIcon: "building", label: "Builder", optional: false },
        {
          key: "approval",
          kind: "approval",
          roleIcon: null,
          label: "You approve",
          optional: false,
        },
        { key: "end", kind: "end", roleIcon: null, label: "Done", optional: false },
      ],
    };

    expect(workflowTrackModel(track)).toEqual({
      text: track.text,
      stations: [
        { key: "column-open", kind: "column", Icon: null, label: "Backlog", optional: false },
        { key: "triage", kind: "person", Icon: User, label: "Triage", optional: true },
        {
          key: "build",
          kind: "agent",
          Icon: WORKFLOW_ICONS.building,
          label: "Builder",
          optional: false,
        },
        {
          key: "approval",
          kind: "person",
          Icon: UserCheck,
          label: "You approve",
          optional: false,
        },
        { key: "end", kind: "end", Icon: Check, label: "Done", optional: false },
      ],
    });
  });
});
