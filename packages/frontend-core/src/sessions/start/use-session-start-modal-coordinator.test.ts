import { specPlanBuildWorkflow } from "@openducktor/workflows";

import { describe, expect, test } from "bun:test";
import { buildSessionStartModalTitle } from "./use-session-start-modal-coordinator";

describe("use-session-start-modal-coordinator", () => {
  test("builds role-specific session start titles", () => {
    expect(buildSessionStartModalTitle("spec", specPlanBuildWorkflow)).toBe("Start Spec session");
    expect(buildSessionStartModalTitle("planner", specPlanBuildWorkflow)).toBe(
      "Start Planner session",
    );
    expect(buildSessionStartModalTitle("build", specPlanBuildWorkflow)).toBe(
      "Start Builder session",
    );
    expect(buildSessionStartModalTitle("qa", specPlanBuildWorkflow)).toBe("Start QA session");
  });
});
