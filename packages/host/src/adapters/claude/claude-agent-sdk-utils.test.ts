import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
  toClaudeOdtToolId,
} from "@openducktor/contracts";
import {
  encodeClaudePromptText,
  encodeClaudePromptTextWithSourceRanges,
  toClaudeMessageFromParts,
} from "./claude-agent-sdk-messages";
import { AgentSessionTurnActiveError } from "@openducktor/core";
import { Effect } from "effect";
import { AgentSessionBusyError } from "../../ports/agent-session-send-error";
import {
  fromPromise,
  mutationForTool,
  permissionRequestTypeForTool,
  readStringProp,
  toolPartType,
} from "./claude-agent-sdk-utils";

const slashCommand = {
  id: "review",
  trigger: "review",
  title: "Review",
  source: "command" as const,
  hints: [],
};

const fileReference = {
  id: "src/index.ts",
  path: "src/index.ts",
  name: "index.ts",
  kind: "code" as const,
};

describe("readStringProp", () => {
  test("reads SDK text when an unrelated optional field is undefined", () => {
    expect(readStringProp({ message: "Ready", error: undefined }, "message")).toBe("Ready");
    expect(readStringProp({ message: " \t", error: undefined }, "message")).toBeUndefined();
    const source = Object.defineProperty({ message: "Ready" }, "error", {
      get: () => {
        throw new Error("SDK accessors must not run during a text read.");
      },
    });
    expect(readStringProp(source, "error")).toBeUndefined();
    expect(readStringProp(source, "message")).toBe("Ready");
  });
});

describe("encodeClaudePromptText", () => {
  test("preserves confirmed text whitespace through native message encoding", async () => {
    const text = "\n  Custom instruction\n{{task.title}}\n ";
    const parts = [{ kind: "text" as const, text }];
    expect(encodeClaudePromptText(parts)).toBe(text);
    expect((await toClaudeMessageFromParts(parts)).message.content).toEqual([
      { type: "text", text },
    ]);
    const encoded = encodeClaudePromptTextWithSourceRanges([
      ...parts,
      { kind: "file_reference", file: fileReference },
    ]);
    expect(encoded.sourceTextByPartIndex[1]?.start).toBe(text.length);
  });
  test("encodes SDK-native slash commands and file references as Claude prompt text", () => {
    expect(
      encodeClaudePromptText([
        { kind: "slash_command", command: slashCommand },
        { kind: "text", text: " " },
        { kind: "file_reference", file: fileReference },
        { kind: "text", text: " please" },
      ]),
    ).toBe("/review @src/index.ts please");
  });

  test("quotes file references that contain spaces", () => {
    const encoded = encodeClaudePromptTextWithSourceRanges([
      { kind: "text", text: "Inspect " },
      {
        kind: "file_reference",
        file: {
          id: "docs/My File.md",
          path: "docs/My File.md",
          name: "My File.md",
          kind: "code",
        },
      },
    ]);

    expect(encoded).toEqual({
      text: 'Inspect @"docs/My File.md"',
      sourceTextByPartIndex: [
        undefined,
        {
          value: '@"docs/My File.md"',
          start: 8,
          end: 26,
        },
      ],
    });
  });

  test("preserves whitespace in SDK-native slash command names", () => {
    expect(
      encodeClaudePromptText([
        {
          kind: "slash_command",
          command: {
            id: "gitnexus:generate_map (MCP)",
            trigger: "gitnexus:generate_map (MCP)",
            title: "gitnexus:generate_map (MCP)",
            source: "command",
            hints: ["repo"],
          },
        },
      ]),
    ).toBe("/gitnexus:generate_map (MCP)");
  });

  test("rejects slash-command parts without a native Claude trigger", () => {
    expect(() =>
      encodeClaudePromptText([
        {
          kind: "slash_command",
          // @ts-expect-error This malformed command verifies the missing-trigger error path.
          command: {
            id: "review",
            title: "Review",
            source: "command",
            hints: [],
          },
        },
      ]),
    ).toThrow("cannot encode a slash command without a trigger");
  });

  test("encodes skill mentions as Claude skill slash commands", () => {
    expect(
      encodeClaudePromptText([
        {
          kind: "skill_mention",
          skill: {
            id: "pdf",
            name: "pdf",
            path: "pdf",
          },
        },
        { kind: "text", text: " summarize this" },
      ]),
    ).toBe("/pdf summarize this");
  });

  test("rejects explicit subagent references that Claude does not advertise", () => {
    expect(() =>
      encodeClaudePromptText([
        {
          kind: "subagent_reference",
          subagent: { id: "reviewer", name: "reviewer" },
        },
      ]),
    ).toThrow("does not support explicit subagent references");
  });

  test("rejects attachments instead of silently dropping them", () => {
    expect(() =>
      encodeClaudePromptText([
        {
          kind: "attachment",
          attachment: {
            id: "attachment-1",
            kind: "pdf",
            name: "invoice.pdf",
            path: "/tmp/invoice.pdf",
          },
        },
      ]),
    ).toThrow("cannot encode pdf attachment");
  });
});

describe("Claude tool classification", () => {
  test.each(ODT_WORKFLOW_DESIGNER_TOOL_NAMES)(
    "preserves Workflow designer presentation for %s",
    (name) => {
      for (const tool of [name, toClaudeOdtToolId(ODT_WORKFLOWS_MCP_SERVER_NAME, name)]) {
        expect(toolPartType(tool)).toBe("generic");
        expect(permissionRequestTypeForTool(tool)).toBe("runtime_tool");
      }
    },
  );

  test.each(["Edit", "Write"])("keeps native %s calls as file edits", (tool) => {
    expect(toolPartType(tool)).toBe("file_edit");
    expect(permissionRequestTypeForTool(tool)).toBe("file_change");
  });

  test("classifies Claude task tools as TODO tools", () => {
    expect(toolPartType("TaskCreate")).toBe("todo");
    expect(toolPartType("TaskUpdate")).toBe("todo");
    expect(toolPartType("TaskGet")).toBe("todo");
    expect(toolPartType("TaskList")).toBe("todo");
  });

  test("classifies Claude AskUserQuestion tool rows as question tools", () => {
    expect(toolPartType("AskUserQuestion")).toBe("question");
    expect(toolPartType("permission_ask_user_question")).toBe("question");
  });

  test("classifies Claude web tools as web tools, not as file searches", () => {
    expect(toolPartType("WebSearch")).toBe("web");
    expect(toolPartType("WebFetch")).toBe("web");
    expect(toolPartType("Grep")).toBe("search");
  });
});

describe("toClaudeMessageFromParts", () => {
  test("encodes text-only slash commands as Claude SDK content blocks", async () => {
    await expect(
      toClaudeMessageFromParts([
        { kind: "slash_command", command: slashCommand },
        { kind: "text", text: " src/index.ts" },
      ]),
    ).resolves.toEqual({
      type: "user",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [{ type: "text", text: "/review src/index.ts" }],
      },
    });
  });

  test("encodes image attachments as Claude SDK content blocks", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "openducktor-claude-attachment-"));
    try {
      const imagePath = join(workspace, "screenshot.png");
      await writeFile(imagePath, Buffer.from("png-bytes"));

      await expect(
        toClaudeMessageFromParts([
          { kind: "text", text: "\n  Inspect this\n " },
          {
            kind: "attachment",
            attachment: {
              id: "attachment-1",
              kind: "image",
              mime: "image/png",
              name: "screenshot.png",
              path: imagePath,
            },
          },
          { kind: "text", text: "\n please\n " },
        ]),
      ).resolves.toEqual({
        type: "user",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            { type: "text", text: "\n  Inspect this\n " },
            {
              type: "image",
              source: {
                type: "base64",
                media_type: "image/png",
                data: Buffer.from("png-bytes").toString("base64"),
              },
            },
            { type: "text", text: "\n please\n " },
          ],
        },
      });
    } finally {
      await rm(workspace, { force: true, recursive: true });
    }
  });

  test("encodes PDF attachments as Claude SDK document blocks", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "openducktor-claude-attachment-"));
    try {
      const pdfPath = join(workspace, "brief.pdf");
      await writeFile(pdfPath, Buffer.from("%PDF"));

      await expect(
        toClaudeMessageFromParts([
          {
            kind: "attachment",
            attachment: {
              id: "attachment-1",
              kind: "pdf",
              mime: "application/pdf",
              name: "brief.pdf",
              path: pdfPath,
            },
          },
        ]),
      ).resolves.toMatchObject({
        message: {
          content: [
            {
              type: "document",
              title: "brief.pdf",
              source: {
                type: "base64",
                media_type: "application/pdf",
                data: Buffer.from("%PDF").toString("base64"),
              },
            },
          ],
        },
      });
    } finally {
      await rm(workspace, { force: true, recursive: true });
    }
  });

  test("rejects image MIME types the Claude SDK message contract does not support", async () => {
    await expect(
      toClaudeMessageFromParts([
        {
          kind: "attachment",
          attachment: {
            id: "attachment-1",
            kind: "image",
            mime: "image/heic",
            name: "photo.heic",
            path: "/tmp/photo.heic",
          },
        },
      ]),
    ).rejects.toThrow("supports image attachments only as JPEG, PNG, GIF, or WebP");
  });
});

describe("mutationForTool", () => {
  test("leaves Bash mutation classification to Claude", () => {
    expect(mutationForTool("Bash", { command: "rg Claude packages/host" })).toBe("unknown");
    expect(mutationForTool("Bash", { command: "rm -rf dist" })).toBe("unknown");
    expect(mutationForTool("Bash", { command: "node scripts/update.js" })).toBe("unknown");
  });

  test("classifies native tools without parsing shell commands", () => {
    expect(mutationForTool("Agent")).toBe("unknown");
    expect(mutationForTool("WebFetch")).toBe("unknown");
    expect(mutationForTool("WebSearch")).toBe("unknown");
    expect(mutationForTool("Skill")).toBe("read_only");
    expect(mutationForTool("Write")).toBe("mutating");
    expect(mutationForTool("Edit")).toBe("mutating");
    expect(mutationForTool("MultiEdit")).toBe("mutating");
    expect(mutationForTool("NotebookEdit")).toBe("mutating");
    expect(mutationForTool("TodoWrite")).toBe("mutating");
  });

  test("does not classify an MCP tool by the words in its name", () => {
    expect(mutationForTool("mcp__todoist__find-tasks")).toBe("unknown");
    expect(mutationForTool("mcp__notebooklm__list_sources")).toBe("unknown");
    expect(mutationForTool("mcp__filesystem__write_file")).toBe("unknown");
  });

  test("classifies OpenDucktor task and page reads, workflow writes, and browser actions", () => {
    expect(mutationForTool("mcp__openducktor__odt_read_task")).toBe("read_only");
    expect(mutationForTool("mcp__openducktor__odt_set_task_artifact")).toBe("mutating");
    expect(mutationForTool("mcp__openducktor__odt_set_spec")).toBe("unknown");
    expect(mutationForTool("mcp__openducktor__odt_browser_click")).toBe("unknown");
    expect(mutationForTool("mcp__openducktor__odt_browser_snapshot")).toBe("read_only");
  });
});

describe("fromPromise", () => {
  test("turns a delivery failure of the Claude runtime into a typed host error", async () => {
    const result = await Effect.runPromise(
      Effect.result(
        fromPromise("claudeRuntime.sendUserMessage", async () => {
          throw new AgentSessionTurnActiveError("session-1");
        }),
      ),
    );

    expect(result._tag).toBe("Failure");
    if (result._tag !== "Failure") throw new Error("Expected a busy failure");
    expect(result.failure).toBeInstanceOf(AgentSessionBusyError);
  });
});
