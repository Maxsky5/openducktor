import { describe, expect, test } from "bun:test";
import type { AgentAssetDraft, AgentAssetIssue } from "@openducktor/contracts";
import { validateAgentAssetDraft } from "./agent-asset-drafts";

const subagent = (name: string) => ({
  kind: "subagent" as const,
  name,
  description: "Helps",
  instructions: "Body\n",
});

describe("validateAgentAssetDraft", () => {
  test("takes a subagent path with safe parts, and only a plain name for other kinds", () => {
    expect(validateAgentAssetDraft(subagent("team/helper"))).toEqual([]);
    for (const name of ["team//helper", "../helper", "team/.hidden", "/helper"]) {
      expect(validateAgentAssetDraft(subagent(name))[0]?.field).toBe("name");
    }
    const skill = {
      kind: "skill" as const,
      name: "team/review",
      description: "R",
      instructions: "B",
      invocation: "agent_and_user" as const,
    };
    expect(validateAgentAssetDraft(skill)[0]?.field).toBe("name");
  });

  test("asks for the name of an MCP value instead of a name rule", () => {
    const issues = validateAgentAssetDraft({
      kind: "mcp_server",
      name: "docs",
      transport: "stdio",
      command: "npx",
      args: [],
      env: [{ key: "", value: { keep: true } }],
      url: "",
      headers: [],
    });
    expect(issues).toEqual([
      {
        runtimeKind: null,
        field: "env",
        message: "Enter a name for each value, or remove the row.",
      },
    ]);
  });

  const nameRules: Array<{
    rule: string;
    env: Extract<AgentAssetDraft, { kind: "mcp_server" }>["env"];
    headers: Extract<AgentAssetDraft, { kind: "mcp_server" }>["headers"];
    fields: AgentAssetIssue["field"][];
  }> = [
    {
      rule: "an environment name with a space",
      env: [{ key: "BAD NAME", value: { set: "x" } }],
      headers: [],
      fields: ["env"],
    },
    {
      rule: "a header name with a space",
      env: [],
      headers: [{ key: "bad header", value: { set: "x" } }],
      fields: ["headers"],
    },
    {
      rule: "header names that differ only in case, while environment names keep their case",
      env: [
        { key: "TOKEN", value: { set: "a" } },
        { key: "token", value: { set: "b" } },
      ],
      headers: [
        { key: "X-Test", value: { set: "a" } },
        { key: "x-test", value: { set: "b" } },
      ],
      fields: ["headers"],
    },
  ];
  test.each(nameRules)("rejects $rule", ({ env, headers, fields }) => {
    const issues = validateAgentAssetDraft({
      kind: "mcp_server",
      name: "docs",
      transport: "remote",
      command: "",
      args: [],
      env,
      url: "https://docs.example/mcp",
      headers,
    });
    expect(issues.map((issue) => issue.field)).toEqual(fields);
  });
});
