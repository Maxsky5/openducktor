import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ODT_ROLE_TOOL_NAMES } from "@openducktor/contracts";
import { specPlanBuildWorkflow } from "./workflow";

describe("workflow docs contract", () => {
  test("transition matrix references canonical workflow tools and statuses", () => {
    const transitionDocPath = join(
      import.meta.dir,
      "../../../../../docs/task-workflow-transition-matrix.md",
    );
    const transitionDoc = readFileSync(transitionDocPath, "utf8");

    for (const { id } of specPlanBuildWorkflow.definition.states) {
      expect(transitionDoc).toContain(`\`${id}\``);
    }

    for (const tool of ODT_ROLE_TOOL_NAMES) {
      expect(transitionDoc).toContain(`\`${tool}\``);
    }
  });
});
