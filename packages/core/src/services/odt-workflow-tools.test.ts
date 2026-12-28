import { describe, expect, test } from "bun:test";
import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { normalizeOdtWorkflowToolName, toOdtWorkflowToolDisplayName } from "./odt-workflow-tools";

describe("odt workflow tools", () => {
  const workflowToolAliasesByCanonical = OPENCODE_RUNTIME_DESCRIPTOR.workflowToolAliasesByCanonical;

  test("normalizes canonical tool names without assuming runtime aliases", () => {
    expect(normalizeOdtWorkflowToolName("odt_set_task_artifact")).toBe("odt_set_task_artifact");
    expect(normalizeOdtWorkflowToolName("  odt_delete_task_artifact  ")).toBe(
      "odt_delete_task_artifact",
    );
    expect(normalizeOdtWorkflowToolName("OpenDucktor_ODT_SET_TASK_ARTIFACT")).toBeNull();
    expect(normalizeOdtWorkflowToolName("functions.openducktor_odt_set_task_artifact")).toBeNull();
    expect(normalizeOdtWorkflowToolName("customprefix_odt_apply_workflow_event")).toBeNull();
    expect(normalizeOdtWorkflowToolName("customprefix_odt_")).toBeNull();
    expect(normalizeOdtWorkflowToolName("customprefix_odt_apply_workflow_event_extra")).toBeNull();
    expect(normalizeOdtWorkflowToolName("ODT_")).toBeNull();
    expect(normalizeOdtWorkflowToolName("read")).toBeNull();
  });

  test("normalizes trusted runtime aliases only when runtime metadata is provided", () => {
    expect(
      normalizeOdtWorkflowToolName(
        "  openducktor_odt_delete_task_artifact  ",
        workflowToolAliasesByCanonical,
      ),
    ).toBe("odt_delete_task_artifact");
    expect(
      normalizeOdtWorkflowToolName(
        "functions.openducktor_odt_set_task_artifact",
        workflowToolAliasesByCanonical,
      ),
    ).toBe("odt_set_task_artifact");
    expect(normalizeOdtWorkflowToolName("openducktor_odt_set_task_artifact_extra")).toBeNull();
    expect(
      normalizeOdtWorkflowToolName(
        "OpenDucktor_ODT_SET_TASK_ARTIFACT",
        workflowToolAliasesByCanonical,
      ),
    ).toBeNull();
  });

  test("formats tool display name from normalized workflow ids", () => {
    expect(toOdtWorkflowToolDisplayName("odt_set_task_artifact")).toBe("set_task_artifact");
    expect(toOdtWorkflowToolDisplayName("openducktor_odt_set_task_artifact")).toBe(
      "openducktor_odt_set_task_artifact",
    );
    expect(
      toOdtWorkflowToolDisplayName(
        "openducktor_odt_set_task_artifact",
        workflowToolAliasesByCanonical,
      ),
    ).toBe("set_task_artifact");
    expect(toOdtWorkflowToolDisplayName("read")).toBe("read");
  });
});
