import { describe, expect, test } from "bun:test";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  ODT_BROWSER_TOOL_NAMES,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import { resolveAgentChatRuntimePresentation } from "./agent-chat-runtime-presentation";

describe("resolveAgentChatRuntimePresentation", () => {
  test.each(["codex", "claude"] as const)(
    "uses task names for %s even when the runtime supplies a raw label",
    (runtimeKind) => {
      const presentation = resolveAgentChatRuntimePresentation({
        runtimeDefinitions: [],
        runtimeKind,
      });
      for (const name of ["create_task", "search_tasks", "update_task"] as const) {
        const raw = runtimeKind === "claude" ? `mcp__openducktor__odt_${name}` : `odt_${name}`;
        expect(presentation.presentToolCall(raw, raw)).toEqual({
          kind: "task",
          displayName: name,
          taskTool: name,
        });
      }
    },
  );
  test.each(["create_task", "search_tasks", "update_task"])(
    "presents %s as a dedicated task tool",
    (name) => {
      const presentation = resolveAgentChatRuntimePresentation({
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
        runtimeKind: "opencode",
      });
      for (const toolName of [
        `odt_${name}`,
        `openducktor_odt_${name}`,
        `functions.openducktor_odt_${name}`,
      ]) {
        expect(presentation.presentToolCall(toolName)).toEqual({
          kind: "task",
          displayName: name,
          taskTool: name,
        });
      }
      expect(presentation.presentToolCall(`other_server.odt_${name}`).kind).toBe("regular");
    },
  );
  test.each([
    ["opencode", "openducktor_odt_browser_click"],
    ["opencode", "functions.openducktor_odt_browser_click"],
    ["claude", "mcp__openducktor__odt_browser_click"],
    ["codex", "odt_browser_click"],
  ] as const)("presents %s %s as a browser action", (runtimeKind, toolName) => {
    const presentation = resolveAgentChatRuntimePresentation({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      runtimeKind,
    });

    expect(presentation.presentToolCall(toolName, toolName)).toEqual({
      kind: "browser",
      displayName: "Browser click",
      action: "click",
    });
  });

  test("never presents a browser tool as a workflow step", () => {
    const presentation = resolveAgentChatRuntimePresentation({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      runtimeKind: "opencode",
    });

    for (const toolName of ODT_BROWSER_TOOL_NAMES) {
      const action = toolName.slice("odt_browser_".length);
      expect(presentation.presentToolCall(`openducktor_${toolName}`)).toEqual({
        kind: "browser",
        displayName: `Browser ${action}`,
        action,
      });
    }
  });

  test("presents a published HTML call as a regular row with a preview display name", () => {
    const presentation = resolveAgentChatRuntimePresentation({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      runtimeKind: "opencode",
    });

    expect(presentation.presentToolCall("openducktor_odt_publish_html")).toEqual({
      kind: "regular",
      displayName: "HTML Preview",
    });
    expect(presentation.presentToolCall("mcp__openducktor__odt_publish_html")).toEqual({
      kind: "regular",
      displayName: "HTML Preview",
    });
  });

  test("gives the live output of running commands only for a runtime that sends it", () => {
    const supports = (runtimeKind: "codex" | "claude" | "opencode") =>
      resolveAgentChatRuntimePresentation({
        runtimeDefinitions: [
          CODEX_RUNTIME_DESCRIPTOR,
          CLAUDE_RUNTIME_DESCRIPTOR,
          OPENCODE_RUNTIME_DESCRIPTOR,
        ],
        runtimeKind,
      }).supportsRunningCommandOutput;

    expect([supports("codex"), supports("claude"), supports("opencode")]).toEqual([
      true,
      false,
      false,
    ]);
  });

  test("projects tool presentation and approval outcomes above the chat render tree", () => {
    const presentation = resolveAgentChatRuntimePresentation({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      runtimeKind: "opencode",
    });

    expect(presentation.runtimeKind).toBe("opencode");
    expect(presentation.supportedApprovalReplyOutcomes).toEqual(
      OPENCODE_RUNTIME_DESCRIPTOR.capabilities.approvals.supportedReplyOutcomes,
    );
    expect(presentation.presentToolCall("openducktor_odt_set_spec")).toEqual({
      kind: "workflow",
      displayName: "set_spec",
      odtTool: null,
    });
    expect(presentation.presentToolCall("bash", "Shell command")).toEqual({
      kind: "regular",
      displayName: "Shell command",
    });
    expect(presentation.presentToolCall("bash", "   ")).toEqual({
      kind: "regular",
      displayName: "bash",
    });
    expect(presentation.presentToolCall("openducktor_odt_set_plan", "Plan update")).toEqual({
      kind: "workflow",
      displayName: "Plan update",
      odtTool: null,
    });
  });

  test("keeps non-runtime chats explicit", () => {
    const presentation = resolveAgentChatRuntimePresentation({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      runtimeKind: null,
    });

    expect(presentation.runtimeKind).toBeNull();
    expect(presentation.supportedApprovalReplyOutcomes).toBeNull();
    expect(presentation.presentToolCall("custom_tool")).toEqual({
      kind: "regular",
      displayName: "custom_tool",
    });
    expect(presentation.presentToolCall("odt_apply_workflow_event")).toEqual({
      kind: "workflow",
      displayName: "Workflow Event",
      odtTool: "odt_apply_workflow_event",
    });
    expect(presentation.presentToolCall("odt_set_pull_request")).toEqual({
      kind: "workflow",
      displayName: "Set Pull Request",
      odtTool: "odt_set_pull_request",
    });
  });

  test("presents a Workflow designer tool that reads as regular and one that changes as workflow", () => {
    const presentation = resolveAgentChatRuntimePresentation({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      runtimeKind: "opencode",
    });

    expect(presentation.presentToolCall("openducktor_workflows_odt_read_workflow")).toEqual({
      kind: "regular",
      displayName: "Read Workflow",
    });
    expect(presentation.presentToolCall("openducktor_workflows_odt_publish_workflow")).toEqual({
      kind: "workflow",
      displayName: "Publish Workflow",
      odtTool: null,
    });
  });

  test("keeps approval outcomes absent when the runtime definition is unavailable", () => {
    const presentation = resolveAgentChatRuntimePresentation({
      runtimeDefinitions: [],
      runtimeKind: "codex",
    });

    expect(presentation.supportedApprovalReplyOutcomes).toBeNull();
  });
});
