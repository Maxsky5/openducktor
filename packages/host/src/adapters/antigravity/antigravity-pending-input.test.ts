import { describe, expect, test } from "bun:test";
import type { CreateElicitationRequest, ToolCallUpdate } from "@agentclientprotocol/sdk/unstable";
import { readAntigravityMcpCall } from "./antigravity-native-payloads";
import {
  decideAntigravityPermission,
  toAntigravityApprovalRequest,
  toAntigravityQuestionForm,
  toAntigravityQuestionResponse,
} from "./antigravity-pending-input";

const questionRequest: CreateElicitationRequest = {
  sessionId: "session-1",
  mode: "form",
  message: "Questions",
  requestedSchema: {
    type: "object",
    properties: {
      q1: {
        type: "string",
        title: "Which database?",
        oneOf: [
          { const: "1", title: "SQLite" },
          { const: "2", title: "Postgres" },
        ],
      },
      q1_other: { type: "string", title: "Other" },
      q2: {
        type: "array",
        title: "Which checks?",
        items: {
          anyOf: [
            { const: "1", title: "Lint" },
            { const: "2", title: "Tests" },
          ],
        },
      },
      q3: { type: "string", title: "Anything else?" },
    },
  },
};

describe("Antigravity questions", () => {
  test("reads each qN field as one question with its answer mode", () => {
    const form = toAntigravityQuestionForm("request-1", questionRequest);

    expect(form?.request).toEqual({
      requestId: "request-1",
      canCancel: true,
      questions: [
        {
          header: "Question 1",
          question: "Which database?",
          options: [
            { label: "SQLite", description: "", value: "1" },
            { label: "Postgres", description: "", value: "2" },
          ],
          custom: true,
        },
        {
          header: "Question 2",
          question: "Which checks?",
          options: [
            { label: "Lint", description: "", value: "1" },
            { label: "Tests", description: "", value: "2" },
          ],
          multiple: true,
        },
        { header: "Question 3", question: "Anything else?", options: [], custom: true },
      ],
    });
  });

  test("answers with the choice values and puts a custom answer in qN_other", () => {
    const form = toAntigravityQuestionForm("request-1", questionRequest);
    if (!form) throw new Error("Expected a question form.");

    expect(toAntigravityQuestionResponse(form, [["MySQL"], ["Lint", "Tests"], ["No"]])).toEqual({
      action: "accept",
      content: { q1_other: "MySQL", q2: ["1", "2"], q3: "No" },
    });
  });

  test("matches a choice value before a label that reads like another value", () => {
    const form = toAntigravityQuestionForm("request-1", {
      ...questionRequest,
      requestedSchema: {
        type: "object",
        properties: {
          q1: {
            type: "string",
            title: "Which level?",
            oneOf: [
              { const: "1", title: "2" },
              { const: "2", title: "3" },
            ],
          },
        },
      },
    });
    if (!form) throw new Error("Expected a question form.");

    expect(toAntigravityQuestionResponse(form, [["2"]])).toEqual({
      action: "accept",
      content: { q1: "2" },
    });
  });

  test("cancels the form for Cancel Question and skips a question with no answer", () => {
    const form = toAntigravityQuestionForm("request-1", questionRequest);
    if (!form) throw new Error("Expected a question form.");

    expect(toAntigravityQuestionResponse(form, [])).toEqual({ action: "cancel" });
    expect(toAntigravityQuestionResponse(form, [[], [], ["No"]])).toEqual({
      action: "accept",
      content: { q3: "No" },
    });
  });

  test("refuses a custom answer for a question without an Other field", () => {
    const form = toAntigravityQuestionForm("request-1", questionRequest);
    if (!form) throw new Error("Expected a question form.");

    expect(() => toAntigravityQuestionResponse(form, [[], ["Docs"]])).toThrow(
      "Question 2 accepts only its listed choices.",
    );
  });
});

describe("toAntigravityApprovalRequest", () => {
  test("shows the server, tool, and arguments of a global MCP call", () => {
    const approval = toAntigravityApprovalRequest("request-1", {
      sessionId: "session-1",
      toolCall: {
        toolCallId: "call-1",
        title: "semble.search",
        name: "call_mcp_tool",
        rawInput: { ServerName: "semble", ToolName: "search", Arguments: { query: "auth" } },
      },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });

    expect(approval).toMatchObject({
      requestType: "runtime_tool",
      summary: "semble: search",
      tool: { name: "semble.search", input: { query: "auth" } },
      mutation: "unknown",
      supportedReplyOutcomes: ["approve_once", "reject"],
    });
    // The ACP title names the call, so the tool keeps only its name.
    expect(approval.tool?.title).toBeUndefined();
  });
});

const permission = (name: string, rawInput: ToolCallUpdate["rawInput"] = {}) => ({
  sessionId: "session-1",
  toolCall: { toolCallId: "call-1", name, kind: "other" as const, rawInput },
  options: [],
});

test("delegated ACP calls cannot bypass inherited denials or enable other MCP servers", () => {
  const check = (name: string, readOnly = true) =>
    decideAntigravityPermission(permission(name), {
      readOnly,
      approvesRequests: true,
      delegation: {
        rolePolicy: { readOnly, tools: ["odt_get_subagent"] },
        mcpTools: ["odt_get_subagent"],
        native: [{ kind: "antigravity", policy: { mode: "default" } }],
      },
    });
  expect(check("mcp_other_tool", false).kind).toBe("refuse");
  expect(check("mcp_openducktor_unknown", false).kind).toBe("refuse");
  expect(check("run_command", false).kind).toBe("allow");
  expect(check("mcp_openducktor_odt_get_subagent").kind).toBe("allow");
  for (const name of [
    "mcp_openducktor_odt_create_task",
    "call_mcp_tool",
    "mcp_other_tool",
    "run_command",
  ])
    expect(check(name).kind).toBe("refuse");
});

describe("readAntigravityMcpCall", () => {
  const managedCall = (name: string, rawInput?: ToolCallUpdate["rawInput"]) => {
    const call = readAntigravityMcpCall(permission(name, rawInput).toolCall);
    return call?.managed ? call : null;
  };

  test("reads only an OpenDucktor tool of a server that the session request sends", () => {
    expect(managedCall("mcp_openducktor_odt_read_task", { taskId: "t" })).toEqual({
      managed: true,
      serverName: "openducktor",
      toolName: "odt_read_task",
      args: { taskId: "t" },
      requiresApproval: false,
    });
    // Each server has only its own tools.
    expect(managedCall("mcp_openducktor_odt_publish_workflow")).toBeNull();
    expect(managedCall("mcp_openducktor_workflows_odt_read_task")).toBeNull();
  });

  test("reads a call_mcp_tool call of a managed server as a managed call", () => {
    expect(
      managedCall("call_mcp_tool", {
        ServerName: "openducktor",
        ToolName: "odt_publish_html",
        Arguments: { html: "<p>Hi</p>", title: "Hi", toolSummary: "Publish a preview" },
      }),
    ).toEqual({
      managed: true,
      serverName: "openducktor",
      toolName: "odt_publish_html",
      args: { html: "<p>Hi</p>", title: "Hi" },
      requiresApproval: false,
    });
    expect(
      managedCall("call_mcp_tool", {
        ServerName: "openducktor_workflows",
        ToolName: "odt_publish_workflow",
        Arguments: {},
      }),
    ).toMatchObject({ managed: true, requiresApproval: true });
    // Each server has only its own tools.
    expect(
      managedCall("call_mcp_tool", { ServerName: "openducktor", ToolName: "odt_unknown" }),
    ).toBeNull();
    expect(
      managedCall("call_mcp_tool", {
        ServerName: "openducktor_workflows",
        ToolName: "odt_read_task",
      }),
    ).toBeNull();
  });
});
