import { SPEC_PLAN_BUILD_BOARD } from "@openducktor/workflows";
import { describe, expect, test } from "bun:test";
import { laneTheme, statusBadgeClassName } from "./task-status-presentation";

describe("task-status-presentation", () => {
  test.each([
    { id: "spec_ready", label: "Spec ready", badge: "pending", lane: "violet" },
    { id: "ready_for_dev", label: "Ready for dev", badge: "info", lane: "sky" },
    { id: "ai_review", label: "AI review", badge: "review-badge", lane: "indigo" },
    { id: "human_review", label: "Human review", badge: "approval-badge", lane: "cyan" },
  ])("keeps the badge and lane families of $id aligned", ({ id, label, badge, lane }) => {
    const state = SPEC_PLAN_BUILD_BOARD.states.find((entry) => entry.id === id)!;
    expect(state.label).toBe(label);
    expect(statusBadgeClassName(state)).toContain(badge);
    expect(laneTheme(state.tone).headerAccentClass).toContain(lane);
  });
});
