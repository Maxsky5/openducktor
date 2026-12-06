import { expect, test } from "bun:test";
import { toWorkflowsMcpEnvironment } from "./managed-mcp-server";

test("keeps the workspace binding, drops the tool list, and selects the workflows mode", () => {
  expect(
    toWorkflowsMcpEnvironment({
      ODT_WORKSPACE_ID: "workspace-1",
      ODT_HOST_URL: "http://127.0.0.1:4100",
      ODT_ALLOWED_TOOLS: "odt_read_task",
    }),
  ).toEqual({
    ODT_WORKSPACE_ID: "workspace-1",
    ODT_HOST_URL: "http://127.0.0.1:4100",
    ODT_MCP_SERVER_MODE: "workflows",
  });
});
