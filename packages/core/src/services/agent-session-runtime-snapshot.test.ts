import { describe, expect, test } from "bun:test";
import {
  agentSessionStatusFromActivity,
  classifyAgentSessionActivity,
} from "./agent-session-runtime-snapshot";

describe("agent-session-runtime-snapshot", () => {
  test("classifies pending questions before approvals and retry status", () => {
    const classification = classifyAgentSessionActivity({
      runtimeActivity: "retrying",
      pendingApprovals: [{ requestId: "approval-1" }],
      pendingQuestions: [{ requestId: "question-1" }],
    });

    expect(classification).toBe("waiting_for_question");
    expect(agentSessionStatusFromActivity(classification)).toBe("idle");
  });

  test("classifies pending approvals before retry status", () => {
    const classification = classifyAgentSessionActivity({
      runtimeActivity: "retrying",
      pendingApprovals: [{ requestId: "approval-1" }],
      pendingQuestions: [],
    });

    expect(classification).toBe("waiting_for_permission");
    expect(agentSessionStatusFromActivity(classification)).toBe("idle");
  });

  test("classifies retry as retrying and runtime-running", () => {
    const classification = classifyAgentSessionActivity({
      runtimeActivity: "retrying",
      pendingApprovals: [],
      pendingQuestions: [],
    });

    expect(classification).toBe("retrying");
    expect(agentSessionStatusFromActivity(classification)).toBe("running");
  });

  test("classifies busy as running", () => {
    const classification = classifyAgentSessionActivity({
      runtimeActivity: "running",
      pendingApprovals: [],
      pendingQuestions: [],
    });

    expect(classification).toBe("running");
    expect(agentSessionStatusFromActivity(classification)).toBe("running");
  });

  test("classifies idle without pending input as idle", () => {
    const classification = classifyAgentSessionActivity({
      runtimeActivity: "idle",
      pendingApprovals: [],
      pendingQuestions: [],
    });

    expect(classification).toBe("idle");
    expect(agentSessionStatusFromActivity(classification)).toBe("idle");
  });

  test("keeps runtime-reported waiting activity when no pending payload is present", () => {
    const classification = classifyAgentSessionActivity({
      runtimeActivity: "waiting_for_permission",
      pendingApprovals: [],
      pendingQuestions: [],
    });

    expect(classification).toBe("waiting_for_permission");
    expect(agentSessionStatusFromActivity(classification)).toBe("idle");
  });
});
