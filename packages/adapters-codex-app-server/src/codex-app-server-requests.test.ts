import { describe, expect, test } from "bun:test";
import {
  CODEX_APP_SERVER_SERVER_REQUEST_METHOD,
  type CodexAppServerJsonValue,
} from "@openducktor/contracts";
import {
  classifyCodexRequestMutation,
  codexApprovalResponseForRequest,
  codexServerRequestThreadId,
  parseQuestionRequest,
  toApprovalRequest,
  toMcpElicitationApprovalRequest,
} from "./codex-app-server-requests";

const codexMcpToolApprovalRequest = (
  persist: CodexAppServerJsonValue | undefined,
  includeToolTitle = true,
) => {
  const meta = {
    codex_approval_kind: "mcp_tool_call" as const,
    persist,
  };

  if (includeToolTitle) {
    meta.tool_title = "search";
  }

  return {
    id: 7,
    method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.MCP_SERVER_ELICITATION_REQUEST,
    params: {
      threadId: "thread-1",
      turnId: "turn-1",
      serverName: "semble",
      mode: "form" as const,
      message: 'Allow the semble MCP server to run tool "search"?',
      requestedSchema: { type: "object", properties: {} },
      _meta: meta,
    },
  };
};

describe("Codex App Server request parsing", () => {
  test("keeps only the known fields of a question option", () => {
    const { request } = parseQuestionRequest({
      id: "53",
      method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_TOOL_REQUEST_USER_INPUT,
      params: {
        autoResolutionMs: null,
        isBlocking: true,
        itemId: "item-1",
        threadId: "thread-1",
        turnId: "turn-1",
        questions: [
          {
            id: "question-1",
            header: "Proceed",
            isOther: false,
            isSecret: false,
            question: "Continue?",
            options: [{ label: "Yes", description: "Continue", futureField: true }],
          },
        ],
      },
    });

    // The strict live snapshot schema rejects an unknown field.
    expect(request.questions[0]?.options).toEqual([{ label: "Yes", description: "Continue" }]);
  });

  test("extracts legacy conversation ids as thread identifiers", () => {
    const request = {
      id: 54,
      method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.APPLY_PATCH_APPROVAL,
      params: {
        callId: "call-1",
        conversationId: "thread-legacy",
        fileChanges: {},
        grantRoot: null,
        reason: null,
      },
    };

    expect(codexServerRequestThreadId(request)).toBe("thread-legacy");
  });
});

describe("Codex MCP approval requests", () => {
  test("exposes session and always outcomes when Codex advertises both persist modes", () => {
    const approval = toMcpElicitationApprovalRequest(
      codexMcpToolApprovalRequest(["session", "always"]),
    );

    expect(approval).toMatchObject({
      requestType: "runtime_tool",
      supportedReplyOutcomes: ["approve_once", "approve_session", "approve_always", "reject"],
      tool: { name: "search", title: "search" },
      metadata: { serverName: "semble" },
    });
  });

  test("exposes only the matching persistent outcome for a string persist mode", () => {
    const approval = toMcpElicitationApprovalRequest(codexMcpToolApprovalRequest("session"));

    expect(approval?.supportedReplyOutcomes).toEqual(["approve_once", "approve_session", "reject"]);
  });

  test("uses the server fallback when the pinned producer omits a tool title", () => {
    expect(
      toMcpElicitationApprovalRequest(codexMcpToolApprovalRequest("session", false))?.tool,
    ).toEqual({
      name: "semble MCP tool",
      title: "semble MCP tool",
    });
  });

  test("maps persistent MCP approval outcomes to Codex elicitation response metadata", () => {
    const request = codexMcpToolApprovalRequest(["session", "always"]);

    expect(
      codexApprovalResponseForRequest({
        outcome: "approve_session",
        request,
      }),
    ).toEqual({ action: "accept", content: null, _meta: { persist: "session" } });
    expect(
      codexApprovalResponseForRequest({
        outcome: "approve_always",
        request,
      }),
    ).toEqual({ action: "accept", content: null, _meta: { persist: "always" } });
  });

  test("maps persistent command approvals to Codex session approval decisions", () => {
    const commandRequest = {
      id: 11,
      method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_COMMAND_EXECUTION_REQUEST_APPROVAL,
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "item-1",
        startedAtMs: 1,
      },
    };
    const legacyCommandRequest = {
      id: 12,
      method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.EXEC_COMMAND_APPROVAL,
      params: {
        conversationId: "thread-1",
        callId: "call-1",
        approvalId: null,
        command: ["true"],
        cwd: "/repo",
        reason: null,
        parsedCmd: [],
      },
    };

    expect(
      codexApprovalResponseForRequest({
        outcome: "approve_session",
        request: commandRequest,
      }),
    ).toEqual({ decision: "acceptForSession" });
    expect(
      codexApprovalResponseForRequest({
        outcome: "approve_session",
        request: legacyCommandRequest,
      }),
    ).toEqual({ decision: "approved_for_session" });
  });

  test("exposes session approvals for Codex command decisions that support them", () => {
    const approval = toApprovalRequest({
      id: 15,
      method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_COMMAND_EXECUTION_REQUEST_APPROVAL,
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "item-1",
        startedAtMs: 1,
        availableDecisions: ["accept", "acceptForSession", "cancel"],
      },
    });

    expect(approval.supportedReplyOutcomes).toEqual(["approve_once", "approve_session", "reject"]);
  });

  test("exposes session approvals for file and permission approval requests", () => {
    const fileApproval = toApprovalRequest({
      id: 16,
      method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_FILE_CHANGE_REQUEST_APPROVAL,
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "item-1",
        startedAtMs: 1,
        reason: "Allow this edit?",
      },
    });
    const permissionApproval = toApprovalRequest({
      id: 17,
      method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_PERMISSIONS_REQUEST_APPROVAL,
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "item-1",
        startedAtMs: 1,
        cwd: "/repo",
        reason: "Allow network?",
        permissions: {
          network: { enabled: true },
          fileSystem: null,
        },
      },
    });

    expect(fileApproval.supportedReplyOutcomes).toEqual([
      "approve_once",
      "approve_session",
      "reject",
    ]);
    expect(permissionApproval.supportedReplyOutcomes).toEqual([
      "approve_once",
      "approve_session",
      "reject",
    ]);
    expect(
      codexApprovalResponseForRequest({
        outcome: "approve_session",
        request: {
          id: 16,
          method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_FILE_CHANGE_REQUEST_APPROVAL,
        },
      }),
    ).toEqual({ decision: "acceptForSession" });
  });

  test("projects structured network command approvals as network access requests", () => {
    const request = {
      id: "network-request-1",
      method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_COMMAND_EXECUTION_REQUEST_APPROVAL,
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "item-1",
        startedAtMs: 1,
        reason: "Allow a shell network check?",
        networkApprovalContext: { host: "example.com" },
      },
    };

    expect(toApprovalRequest(request)).toMatchObject({
      requestType: "command_execution",
      title: "Network access approval requested",
      summary: "Allow a shell network check?",
      action: { name: "Network access" },
      mutation: "unknown",
    });
    expect(
      classifyCodexRequestMutation({
        ...request,
        params: {
          ...request.params,
          commandActions: [],
        },
      }),
    ).toBe("unknown");
  });

  test("classifies unparsed command approvals as mutating", () => {
    expect(
      classifyCodexRequestMutation({
        id: 13,
        method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_COMMAND_EXECUTION_REQUEST_APPROVAL,
        params: {
          threadId: "thread-1",
          turnId: "turn-1",
          itemId: "item-1",
          startedAtMs: 1,
          commandActions: [],
        },
      }),
    ).toBe("mutating");
  });
});
