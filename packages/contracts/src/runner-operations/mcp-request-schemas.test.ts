import { describe, expect, test } from "bun:test";
import type { JSONType } from "zod";
import { MCP_SERVER_REQUESTS, type OdtCallerChain } from "./mcp-request-schemas";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const chain = (overrides: Partial<OdtCallerChain> = {}): OdtCallerChain => ({
  runnerId: RUNNER_ID,
  runtimeKind: "codex",
  nativeCaller: { runtime: "codex", runtimeSessionId: "thread-child" },
  sessionChain: ["thread-child", "thread-root"],
  end: "root",
  ...overrides,
});

const toolInvoke = MCP_SERVER_REQUESTS["mcp.toolInvoke"];

const invokeInput = (
  caller: JSONType,
  body: JSONType = { workspaceId: "repo", taskId: "t-1" },
) => ({
  toolName: "odt_set_task_artifact",
  workspaceId: "repo",
  body,
  caller,
});

describe("mcp.toolInvoke", () => {
  test("refuses a chain that is empty or of another runtime than its caller", () => {
    for (const caller of [
      chain({ sessionChain: [] }),
      chain({ runtimeKind: "opencode" }),
      { ...chain(), extra: true },
    ]) {
      expect(toolInvoke.input.safeParse(invokeInput(caller)).success).toBe(false);
    }
  });

  test("refuses a tool that the runner does not forward", () => {
    for (const toolName of ["odt_publish_html", "odt_browser_click", "odt_workflows_mcp_ready"]) {
      expect(toolInvoke.input.safeParse({ ...invokeInput(null), toolName }).success).toBe(false);
    }
    for (const toolName of ["odt_mcp_ready", "odt_read_task", "odt_delete_role"]) {
      expect(toolInvoke.input.safeParse({ ...invokeInput(null), toolName }).success).toBe(true);
    }
  });
});
