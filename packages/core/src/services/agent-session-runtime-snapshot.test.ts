import { describe, expect, test } from "bun:test";
import {
  agentSessionStatusFromActivity,
  classifyAgentSessionActivity,
} from "./agent-session-runtime-snapshot";

describe("agent-session-runtime-snapshot", () => {
  const approval = { requestId: "approval-1" };
  const question = { requestId: "question-1" };

  test.each([
    [
      "pending questions before approvals and retry status",
      "retrying",
      [approval],
      [question],
      "waiting_for_question",
      "idle",
    ],
    [
      "pending approvals before retry status",
      "retrying",
      [approval],
      [],
      "waiting_for_permission",
      "idle",
    ],
    ["retry as retrying and runtime-running", "retrying", [], [], "retrying", "running"],
    ["busy as running", "running", [], [], "running", "running"],
    ["idle without pending input as idle", "idle", [], [], "idle", "idle"],
    [
      "runtime-reported waiting activity without a pending payload as waiting",
      "waiting_for_permission",
      [],
      [],
      "waiting_for_permission",
      "idle",
    ],
  ] as const)(
    "classifies %s",
    (_label, runtimeActivity, pendingApprovals, pendingQuestions, activity, status) => {
      const classification = classifyAgentSessionActivity({
        runtimeActivity,
        pendingApprovals,
        pendingQuestions,
      });

      expect(classification).toBe(activity);
      expect(agentSessionStatusFromActivity(classification)).toBe(status);
    },
  );
});
