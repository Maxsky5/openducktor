import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, test } from "bun:test";
import { verifyClaudeSessionMcpOverrides } from "./claude-agent-sdk-session-mcp";

describe("verifyClaudeSessionMcpOverrides", () => {
  const verify = (
    onRuntimeFailure: "fail" | "notice",
    statuses: McpServerStatus[],
    overrides = [
      {
        name: "linear",
        enabled: true,
        definition: { type: "http", url: "https://mcp.example/linear" },
      },
    ],
  ) =>
    verifyClaudeSessionMcpOverrides({
      mcpPlan: { onRuntimeFailure, overrides },
      existingNotices: [],
      query: { mcpServerStatus: async () => statuses },
      externalSessionId: "sess-1",
      runtimeId: "claude-1",
    });

  test("succeeds when opted-in servers are connected or pending", async () => {
    expect(await verify("fail", [{ name: "linear", status: "connected" }])).toEqual([]);
    expect(await verify("fail", [{ name: "linear", status: "pending" }])).toEqual([]);
  });

  test("throws in fail mode and returns notices in notice mode on auth or connect failures", async () => {
    await expect(
      verify("fail", [{ name: "linear", status: "needs-auth", error: "OAuth expired" }]),
    ).rejects.toThrow("claude mcp login linear");

    await expect(
      verify("fail", [{ name: "linear", status: "failed", error: "ECONNREFUSED" }]),
    ).rejects.toThrow("ECONNREFUSED");

    const notices = await verify("notice", [
      { name: "linear", status: "failed", error: "server offline" },
    ]);
    expect(notices).toEqual([
      expect.objectContaining({ serverName: "linear", reason: expect.stringContaining("offline") }),
    ]);
  });
});
