import { describe, expect, test } from "bun:test";
import {
  odtWorkflowDesignerApprovalText,
  parseOdtRuntimeToolId,
  parseOdtWorkflowsToolId,
} from "./odt-mcp-tool-ids";

describe("OpenDucktor MCP tool IDs", () => {
  test.each([
    "mcp__openducktor_workflows__odt_read_workflow",
    "openducktor_workflows_odt_read_workflow",
    "functions.openducktor_workflows_odt_read_workflow",
    "openducktor_workflows.odt_read_workflow",
    "mcp/openducktor_workflows/odt_read_workflow",
    "mcp__openducktor_workflows__.odt_read_workflow",
    "mcp_openducktor_workflows_odt_read_workflow",
    "mcp_openducktor_workflows_3f2a_odt_read_workflow",
  ])("reads the workflows tool of %s", (toolId) => {
    expect(parseOdtWorkflowsToolId(toolId)).toBe("odt_read_workflow");
    expect(parseOdtRuntimeToolId("openducktor", toolId)).toBeNull();
  });

  test.each([
    "mcp__openducktor__odt_read_task",
    "mcp__openducktor__.odt_read_task",
    "openducktor_odt_read_task",
    "functions.openducktor_odt_read_task",
    "openducktor.odt_read_task",
    "mcp/openducktor/odt_read_task",
  ])("reads the openducktor tool of %s", (toolId) => {
    expect(parseOdtRuntimeToolId("openducktor", toolId)).toBe("odt_read_task");
    expect(parseOdtRuntimeToolId("openducktor_workflows", toolId)).toBeNull();
  });

  test("reads no workflows tool from another server or an unknown tool", () => {
    expect(parseOdtWorkflowsToolId("mcp_openducktor_session_odt_read_workflow")).toBeNull();
    expect(parseOdtWorkflowsToolId("odt_read_workflow")).toBeNull();
    expect(parseOdtWorkflowsToolId("openducktor_workflows_odt_unknown")).toBeNull();
    expect(
      parseOdtRuntimeToolId("openducktor_workflows", "openducktor_workflows_odt_unknown"),
    ).toBe("odt_unknown");
    expect(parseOdtRuntimeToolId("openducktor_workflows", "openducktor_workflows_*")).toBe("*");
    expect(parseOdtRuntimeToolId("openducktor", "customprefix_odt_read_task")).toBeNull();
  });

  test("reads the approval text of a designer approval tool by name or runtime ID", () => {
    const publish = { title: "Publish workflow", summary: expect.any(String) };
    expect(odtWorkflowDesignerApprovalText("odt_publish_workflow")).toEqual(publish);
    expect(odtWorkflowDesignerApprovalText("openducktor_workflows_odt_publish_workflow")).toEqual(
      publish,
    );
    expect(odtWorkflowDesignerApprovalText("odt_read_workflow")).toBeNull();
    expect(odtWorkflowDesignerApprovalText("openducktor_odt_read_task")).toBeNull();
  });
});
