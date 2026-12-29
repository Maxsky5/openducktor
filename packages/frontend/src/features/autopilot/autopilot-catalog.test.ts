import { describe, expect, test } from "bun:test";
import type { AutopilotSettings } from "@openducktor/contracts";
import { getAutopilotSelectedValue, setAutopilotRuleAction } from "./autopilot-catalog";

const createAutopilotSettings = (): AutopilotSettings => ({
  alwaysStartQaReviewsFresh: false,
  rules: [
    {
      workflowId: "openducktor-spec-plan-build",
      eventId: "taskProgressedToSpecReady",
      actionIds: ["startPlanner", "startBuilder"],
    },
    {
      workflowId: "openducktor-spec-plan-build",
      eventId: "taskProgressedToReadyForDev",
      actionIds: [],
    },
    {
      workflowId: "openducktor-spec-plan-build",
      eventId: "taskProgressedToAiReview",
      actionIds: [],
    },
    {
      workflowId: "openducktor-spec-plan-build",
      eventId: "taskRejectedByQa",
      actionIds: [],
    },
    {
      workflowId: "openducktor-spec-plan-build",
      eventId: "taskProgressedToHumanReview",
      actionIds: [],
    },
  ],
});

describe("autopilot-catalog", () => {
  test("a built-in rule edit keeps every other rule and setting", () => {
    const settings = createAutopilotSettings();
    const foreign = {
      workflowId: "other",
      eventId: "taskProgressedToSpecReady",
      actionIds: ["startQa"],
    };
    expect(getAutopilotSelectedValue(foreign)).toBe("action:startQa");
    settings.rules.unshift(foreign);
    const updated = setAutopilotRuleAction(
      settings,
      "openducktor-spec-plan-build",
      "taskProgressedToSpecReady",
      "action:startBuilder",
    );
    const [, edited, ...rest] = settings.rules;
    expect(updated).toEqual({
      ...settings,
      rules: [foreign, { ...edited!, actionIds: ["startBuilder", "startPlanner"] }, ...rest],
    });
  });

  test("returns the original settings object when the selected action is unchanged", () => {
    const settings = createAutopilotSettings();

    expect(
      setAutopilotRuleAction(
        settings,
        "openducktor-spec-plan-build",
        "taskProgressedToSpecReady",
        "action:startPlanner",
      ),
    ).toBe(settings);
  });
});
