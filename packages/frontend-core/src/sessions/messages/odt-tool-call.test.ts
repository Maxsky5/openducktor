import { describe, expect, test } from "bun:test";
import { readOdtToolName, readOdtWorkflowsToolCallName } from "./odt-tool-call";

describe("readOdtToolName", () => {
  test.each([
    "odt_apply_workflow_event",
    "openducktor_odt_apply_workflow_event",
    "functions.openducktor_odt_apply_workflow_event",
    "mcp__openducktor__odt_apply_workflow_event",
    " ODT_APPLY_WORKFLOW_EVENT ",
  ])("reads %s as its canonical name", (tool) => {
    expect(readOdtToolName(tool)).toBe("odt_apply_workflow_event");
  });

  test("reads no ODT tool for another tool", () => {
    expect(readOdtToolName("bash")).toBeNull();
    expect(readOdtToolName("other_server.odt_create_task")).toBeNull();
  });
});

describe("readOdtWorkflowsToolCallName", () => {
  test.each([
    ["the canonical name", "odt_publish_workflow"],
    ["Claude", "mcp__openducktor_workflows__odt_publish_workflow"],
    ["spaced upper case", " MCP__OPENDUCKTOR_WORKFLOWS__ODT_PUBLISH_WORKFLOW "],
  ])("reads the %s form", (_form, tool) => {
    expect(readOdtWorkflowsToolCallName(tool)).toBe("odt_publish_workflow");
  });

  test("reads no workflows tool for an openducktor tool", () => {
    expect(readOdtWorkflowsToolCallName("mcp__openducktor__odt_read_task")).toBeNull();
    expect(readOdtWorkflowsToolCallName("openducktor_odt_read_task")).toBeNull();
  });
});
