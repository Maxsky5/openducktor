import { expect, test } from "bun:test";
import { toManagedMcpHttpServer, toWorkflowsMcpEnvironment } from "./managed-mcp-server";

test("keeps the workspace binding, drops the tool list, and selects the workflows mode", () => {
  expect(
    toWorkflowsMcpEnvironment({
      ODT_WORKSPACE_ID: "workspace-1",
      ODT_HOST_URL: "http://127.0.0.1:4100",
      ODT_HOST_TOKEN: "token-1",
      ODT_ALLOWED_TOOLS: "odt_read_task",
    }),
  ).toEqual({
    ODT_WORKSPACE_ID: "workspace-1",
    ODT_HOST_URL: "http://127.0.0.1:4100",
    ODT_HOST_TOKEN: "token-1",
    ODT_MCP_SERVER_MODE: "workflows",
  });
});

test("puts the token and each variable in a header, and none of them in the URL", () => {
  expect(
    toManagedMcpHttpServer({
      ODT_HOST_URL: "http://127.0.0.1:4100",
      ODT_HOST_TOKEN: "token-1",
      ODT_WORKSPACE_ID: "é\r\nx-odt-runtime-session-id: other",
    }),
  ).toEqual({
    url: "http://127.0.0.1:4100/mcp",
    headers: {
      "x-openducktor-app-token": "token-1",
      "x-odt-workspace-id": "%C3%A9%0D%0Ax-odt-runtime-session-id%3A%20other",
    },
  });
});
