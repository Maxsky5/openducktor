import { describe, expect, test } from "bun:test";
import type { AgentSessionHistoryMessage, AgentToolPart } from "@openducktor/contracts";
import { extractToolErrorPreviewLine } from "@openducktor/core";
import { compactHistoryMessage } from "./session-history-compaction";

const compactAll = (history: readonly AgentSessionHistoryMessage[]): AgentSessionHistoryMessage[] =>
  history.map(compactHistoryMessage);

const assistantWithParts = (
  parts: Extract<AgentSessionHistoryMessage, { role: "assistant" }>["parts"],
  text = "",
): AgentSessionHistoryMessage => ({
  messageId: "m-1",
  role: "assistant",
  timestamp: "2026-12-20T08:00:00.000Z",
  text,
  parts,
});

describe("compactHistoryMessage", () => {
  test("strips file edit diffs, content, and large edit inputs while keeping file paths and counts", () => {
    const editPart: AgentToolPart = {
      kind: "tool",
      messageId: "m-1",
      partId: "p-edit",
      callId: "p-edit",
      tool: "edit",
      toolType: "file_edit",
      status: "completed",
      input: {
        file_path: "src/app.ts",
        old_string: "a".repeat(2000),
        new_string: "b".repeat(2000),
      },
      output: "diff --git a/src/app.ts b/src/app.ts\n" + "+line\n".repeat(400),
      fileDiffs: [
        {
          file: "src/app.ts",
          type: "modified",
          additions: 12,
          deletions: 4,
          diff: "+line\n".repeat(400),
        },
      ],
      fileContent: [
        { file: "src/new.ts", type: "added", content: "export const x = 1;\n".repeat(200) },
      ],
      metadata: { huge: "x".repeat(5000) },
    };

    const [compacted] = compactAll([assistantWithParts([editPart])]);
    const tool = compacted?.parts[0];
    expect(tool?.kind).toBe("tool");
    if (tool?.kind !== "tool") return;
    expect(tool.input).toEqual({ file_path: "src/app.ts" });
    expect(tool.output).toBeUndefined();
    expect(tool.metadata).toBeUndefined();
    expect(tool.fileDiffs).toEqual([
      { file: "src/app.ts", type: "modified", additions: 12, deletions: 4, diff: "" },
    ]);
    expect(tool.fileContent).toEqual([{ file: "src/new.ts", type: "added", content: "" }]);
    expect(tool.detailsOmitted).toEqual({ input: true, output: true });
  });

  test("omits computer_use screenshot base64 into omittedImages and bounds code and output", () => {
    const cuaPart: AgentToolPart = {
      kind: "tool",
      messageId: "m-1",
      partId: "p-cua",
      callId: "p-cua",
      tool: "computer_use",
      toolType: "computer_use",
      status: "completed",
      computerUse: {
        action: "Click save",
        code: "await page.click('#save');\n".repeat(50),
        images: [
          { mimeType: "image/png", dataBase64: "A".repeat(400_000) },
          { mimeType: "image/jpeg", dataBase64: "B".repeat(200_000) },
        ],
      },
      output: "result line\n".repeat(100),
    };

    const [compacted] = compactAll([assistantWithParts([cuaPart])]);
    const tool = compacted?.parts[0];
    expect(tool?.kind).toBe("tool");
    if (tool?.kind !== "tool") return;
    expect(tool.computerUse?.images).toBeUndefined();
    expect(tool.computerUse?.omittedImages).toEqual([
      { mimeType: "image/png" },
      { mimeType: "image/jpeg" },
    ]);
    expect(tool.computerUse?.action).toBe("Click save");
    expect(tool.computerUse?.code?.length).toBeLessThanOrEqual(128);
    expect(tool.output?.length).toBeLessThanOrEqual(200);
    expect(tool.detailsOmitted).toEqual({ input: true, output: true });
  });

  test("drops completed read/search/bash output while keeping deferred raster image slots", () => {
    const readPart: AgentToolPart = {
      kind: "tool",
      messageId: "m-1",
      partId: "p-read",
      callId: "p-read",
      tool: "read",
      toolType: "read",
      status: "completed",
      input: { file_path: "src/index.ts" },
      output: "const a = 1;\n".repeat(500),
      resultContent: [
        { kind: "text", text: "const a = 1;\n".repeat(500) },
        {
          kind: "file",
          file: {
            name: "diagram.png",
            mime: "image/png",
            uri: "data:image/png;base64," + "A".repeat(50_000),
          },
        },
      ],
    };

    const [compacted] = compactAll([assistantWithParts([readPart])]);
    const tool = compacted?.parts[0];
    expect(tool?.kind).toBe("tool");
    if (tool?.kind !== "tool") return;
    expect(tool.output).toBeUndefined();
    expect(tool.resultContent).toEqual([
      { kind: "file", file: { name: "diagram.png", mime: "image/png" } },
    ]);
    expect(tool.detailsOmitted).toEqual({ output: true });
  });

  test("preserves exact failure preview line and exit code on failed bash commands", () => {
    const rawError = `${"Running test suite...\n".repeat(120)}packages/core/src/a.ts:18:4 - error TS2345: Type mismatch\nFound 1 error.\n`;
    const bashPart: AgentToolPart = {
      kind: "tool",
      messageId: "m-1",
      partId: "p-bash",
      callId: "p-bash",
      tool: "bash",
      toolType: "bash",
      status: "error",
      input: { command: "bun run typecheck" },
      error: rawError,
      output: rawError,
      metadata: { exit: 1, verboseLog: "z".repeat(4000) },
    };

    const [compacted] = compactAll([assistantWithParts([bashPart])]);
    const tool = compacted?.parts[0];
    expect(tool?.kind).toBe("tool");
    if (tool?.kind !== "tool") return;
    expect(tool.error).toBe(extractToolErrorPreviewLine(rawError));
    expect(tool.output).toBeUndefined();
    expect(tool.metadata).toEqual({ exit: 1 });
    expect(tool.detailsOmitted).toEqual({ output: true });
  });

  test("preserves browser screenshot paths and whole-output ODT tools while stripping duplicate text", () => {
    const browserPart: AgentToolPart = {
      kind: "tool",
      messageId: "m-1",
      partId: "p-browser",
      callId: "p-browser",
      tool: "odt_browser_screenshot",
      toolType: "generic",
      status: "completed",
      output: `Saved to file:///tmp/shot.png\n${"accessibility tree node\n".repeat(400)}`,
    };
    const taskPart: AgentToolPart = {
      kind: "tool",
      messageId: "m-1",
      partId: "p-task",
      callId: "p-task",
      tool: "odt_create_task",
      toolType: "workflow",
      status: "completed",
      output: JSON.stringify({ id: "task-1", title: "Fix mobile transcripts" }),
    };

    const messages: AgentSessionHistoryMessage[] = [
      {
        messageId: "u-1",
        role: "user",
        timestamp: "2026-12-20T08:00:01.000Z",
        text: "Hello",
        displayParts: [{ kind: "text", text: "Hello" }],
        state: "read",
        parts: [
          { kind: "text", messageId: "u-1", partId: "u-1:t", text: "Hello", completed: true },
        ],
      },
      assistantWithParts(
        [
          browserPart,
          taskPart,
          { kind: "text", messageId: "m-1", partId: "m-1:t", text: "Done.", completed: true },
          { kind: "step", messageId: "m-1", partId: "m-1:s0", phase: "start" },
          { kind: "step", messageId: "m-1", partId: "m-1:s1", phase: "finish", reason: "stop" },
        ],
        "Done.",
      ),
    ];

    const compacted = compactAll(messages);
    expect(compacted).toHaveLength(2);
    expect(compacted[0]).toMatchObject({ role: "user", displayParts: [], parts: [] });

    const assistant = compacted[1];
    expect(assistant?.role).toBe("assistant");
    if (assistant?.role !== "assistant") return;
    expect(assistant.text).toBe("");
    // Non-stop step part is pruned while stop finish step is preserved.
    expect(assistant.parts.map((part) => part.kind)).toEqual(["tool", "tool", "text", "step"]);
    const [bTool, tTool] = assistant.parts;
    if (bTool?.kind === "tool") {
      expect(bTool.output).toContain("Saved to file:///tmp/shot.png");
      expect(bTool.detailsOmitted).toEqual({ output: true });
    }
    if (tTool?.kind === "tool") {
      expect(tTool.output).toBe(taskPart.output);
      expect(tTool.detailsOmitted).toBeUndefined();
    }
  });

  test.each(["", "\n"])(
    "keeps the count of lines of a cut shell command that ends with %j",
    (end) => {
      const command = `cat > notes.md <<'EOF'\n${"a line of the notes\n".repeat(200)}EOF${end}`;
      const compacted = compactHistoryMessage(
        assistantWithParts([
          {
            kind: "tool",
            messageId: "m-1",
            partId: "p-bash",
            callId: "p-bash",
            tool: "bash",
            toolType: "bash",
            status: "completed",
            input: { command },
            output: "ok",
          },
        ]),
      );
      const part = compacted.role === "assistant" ? compacted.parts[0] : undefined;
      const kept = part?.kind === "tool" ? String(part.input?.command) : "";

      expect(kept.length).toBeLessThan(command.length);
      expect(kept.split("\n")).toHaveLength(command.split("\n").length);
      expect(kept.endsWith("\n")).toBe(command.endsWith("\n"));
      expect(part?.kind === "tool" && part.detailsOmitted?.input).toBe(true);
    },
  );

  test("preserves inline card inputs, multi-line shell commands, priority arrays, and subagent prompts", () => {
    const longNote = `## Summary\n${"- Completed step\n".repeat(80)}`;
    const longDescription = `Detailed task spec:\n${"Requirement paragraph.\n".repeat(60)}`;
    const multiLineCommand = `cd /Users/dev/very/long/workspace/path/for/monorepo && \\\n${"echo line\n".repeat(40)}bun run test`;
    const manyCodes = Array.from({ length: 14 }, (_, index) => `artifact_${index}`);
    const fullPrompt = "Inspect every runtime adapter carefully. ".repeat(250);

    const [compacted] = compactAll([
      assistantWithParts([
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-wf",
          callId: "p-wf",
          tool: "odt_apply_workflow_event",
          toolType: "workflow",
          status: "completed",
          input: { taskId: "t-1", eventId: "build-completed", note: longNote },
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-send",
          callId: "p-send",
          tool: "odt_send_session_message",
          toolType: "generic",
          status: "completed",
          input: { session: "chat:c-1", message: longNote },
          output: JSON.stringify({ sendId: "s-1", delivery: "started" }),
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-task",
          callId: "p-task",
          tool: "odt_create_task",
          toolType: "workflow",
          status: "completed",
          input: { title: "Big task", description: longDescription },
          output: JSON.stringify({
            task: {
              id: "t-2",
              title: "Big task",
              status: "open",
              priority: 1,
              issueType: "task",
              labels: [],
            },
          }),
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-bash",
          callId: "p-bash",
          tool: "bash",
          toolType: "bash",
          status: "completed",
          input: { command: multiLineCommand },
          output: "ok",
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-art",
          callId: "p-art",
          tool: "odt_read_task_artifacts",
          toolType: "workflow",
          status: "completed",
          input: { taskId: "t-1", codes: manyCodes },
          output: "artifact text",
        },
        {
          kind: "subagent",
          messageId: "m-1",
          partId: "p-sub",
          correlationKey: "part:p-sub",
          status: "completed",
          agent: "research",
          description: "Audit runtimes",
          prompt: fullPrompt,
        },
      ]),
    ]);

    expect(compacted?.role).toBe("assistant");
    if (compacted?.role !== "assistant") return;
    expect(compacted.parts.map((part) => part.kind)).toEqual([
      "tool",
      "tool",
      "tool",
      "tool",
      "tool",
      "subagent",
    ]);
    const [wf, send, task, bash, art, sub] = compacted.parts;
    if (wf?.kind === "tool") expect(wf.input?.note).toBe(longNote);
    if (send?.kind === "tool") expect(send.input?.message).toBe(longNote);
    if (task?.kind === "tool") expect(task.input?.description).toBe(longDescription);
    if (bash?.kind === "tool") expect(bash.input?.command).toBe(multiLineCommand);
    if (art?.kind === "tool") expect(art.input?.codes).toEqual(manyCodes);
    if (sub?.kind === "subagent") {
      expect(sub.description).toBe("Audit runtimes");
      expect(sub.prompt).toBe(fullPrompt);
    }
  });

  test("preserves cancelled vs failed error phase and drops oversized ODT JSON outputs cleanly", () => {
    const cancelledError = `Command cancelled by user\n${"info line\n".repeat(40)}later error mention in log`;
    const clippedCancelledError = `Request ${"x".repeat(320)} cancelled by user`;
    const failedWithAbortLine = `Build step failed with diagnostics\n${"context\n".repeat(40)}error: worker aborted unexpectedly`;
    const nonOdtJsonError = JSON.stringify({
      error: { message: `Upstream HTTP 502 while reading symbol table ${"x".repeat(300)}` },
    });
    const genericJsonOutput = JSON.stringify({
      message: "Indexed 42 files successfully",
      payload: "z".repeat(4000),
    });
    const hugeOdtSearchOutput = JSON.stringify({
      totalCount: 120,
      results: Array.from({ length: 120 }, (_, index) => ({
        task: {
          id: `t-${index}`,
          title: `Task ${index}`,
          status: "open",
          priority: 2,
          issueType: "task",
          labels: [],
          description: "d".repeat(2000),
        },
      })),
    });
    const whitespaceCuaCode = `${" ".repeat(160)}await page.click('#ok');`;

    const [compacted] = compactAll([
      assistantWithParts([
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-cancel",
          callId: "p-cancel",
          tool: "bash",
          toolType: "bash",
          status: "error",
          input: { command: "bun test" },
          error: cancelledError,
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-cancel-long",
          callId: "p-cancel-long",
          tool: "bash",
          toolType: "bash",
          status: "error",
          input: { command: "bun test" },
          error: clippedCancelledError,
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-fail",
          callId: "p-fail",
          tool: "bash",
          toolType: "bash",
          status: "error",
          input: { command: "bun run build" },
          error: failedWithAbortLine,
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-json-err",
          callId: "p-json-err",
          tool: "custom_mcp",
          toolType: "generic",
          status: "error",
          error: nonOdtJsonError,
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-json-out",
          callId: "p-json-out",
          tool: "custom_mcp",
          toolType: "generic",
          status: "completed",
          output: genericJsonOutput,
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-huge-odt",
          callId: "p-huge-odt",
          tool: "odt_search_tasks",
          toolType: "workflow",
          status: "completed",
          output: hugeOdtSearchOutput,
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-cua-ws",
          callId: "p-cua-ws",
          tool: "computer_use",
          toolType: "computer_use",
          status: "completed",
          input: { raw: "ignored" },
          computerUse: { action: "Click", code: whitespaceCuaCode },
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-cua-short",
          callId: "p-cua-short",
          tool: "computer_use",
          toolType: "computer_use",
          status: "completed",
          input: { raw: "ignored" },
          computerUse: { action: "Short", code: "click()" },
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-meta",
          callId: "p-meta",
          tool: "custom_meta",
          toolType: "generic",
          status: "completed",
          metadata: { exit: 0, extra: "stripped" },
        },
      ]),
    ]);

    expect(compacted?.role).toBe("assistant");
    if (compacted?.role !== "assistant") return;
    expect(compacted.parts.map((part) => part.kind)).toEqual([
      "tool",
      "tool",
      "tool",
      "tool",
      "tool",
      "tool",
      "tool",
      "tool",
      "tool",
    ]);
    const [cancel, cancelLong, fail, jsonErr, jsonOut, hugeOdt, cuaWs, cuaShort, metaTool] =
      compacted.parts;
    if (cancel?.kind === "tool") expect(cancel.error).toContain("Command cancelled by user");
    if (cancelLong?.kind === "tool") {
      expect(cancelLong.error?.toLowerCase()).toContain("cancelled");
    }
    if (fail?.kind === "tool") {
      expect(fail.error).toContain("Build step failed");
      expect(fail.error).not.toContain("aborted");
    }
    if (jsonErr?.kind === "tool") {
      expect(jsonErr.error).toBe("{}");
      expect(jsonErr.detailsOmitted?.output).toBe(true);
    }
    if (jsonOut?.kind === "tool") {
      expect(jsonOut.output?.length).toBeLessThanOrEqual(256);
      expect(jsonOut.detailsOmitted?.output).toBe(true);
    }
    if (hugeOdt?.kind === "tool") {
      expect(hugeOdt.detailsOmitted?.output).toBe(true);
      expect(hugeOdt.output).toBeUndefined();
    }
    if (cuaWs?.kind === "tool") {
      expect(cuaWs.computerUse?.code).toBe("await page.click('#ok');");
      expect(cuaWs.detailsOmitted?.input).toBe(true);
    }
    if (cuaShort?.kind === "tool") {
      expect(cuaShort.computerUse?.code).toBe("click()");
      expect(cuaShort.detailsOmitted).toBeUndefined();
    }
    if (metaTool?.kind === "tool") {
      expect(metaTool.metadata).toEqual({ exit: 0 });
      expect(metaTool.detailsOmitted).toBeUndefined();
    }
  });

  test("prunes internal Codex metadata without falsely setting detailsOmitted.output", () => {
    const compacted = compactHistoryMessage(
      assistantWithParts([
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-odt",
          callId: "p-odt",
          tool: "odt_search_tasks",
          toolType: "workflow",
          status: "completed",
          metadata: { rawToolName: "mcp__openducktor__odt_search_tasks", server: "openducktor" },
          output: JSON.stringify({ tasks: [] }),
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-cua",
          callId: "p-cua",
          tool: "computer_use",
          toolType: "computer_use",
          status: "completed",
          metadata: { rawToolName: "computer_use" },
          computerUse: { action: "Reset session", code: "reset()" },
          output: "ok",
        },
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-edit-empty",
          callId: "p-edit-empty",
          tool: "apply_patch",
          toolType: "file_edit",
          status: "completed",
          metadata: { rawToolName: "apply_patch" },
          fileDiffs: [{ file: "src/a.ts", type: "modified", additions: 1, deletions: 0, diff: "" }],
        },
      ]),
    );
    expect(compacted.role).toBe("assistant");
    if (compacted.role !== "assistant") return;
    for (const part of compacted.parts) {
      expect(part.kind).toBe("tool");
      if (part.kind !== "tool") continue;
      expect(part.metadata).toBeUndefined();
      expect(part.detailsOmitted).toBeUndefined();
    }
  });

  test("strips remote uri alongside omitted inline raster downloadUri while keeping intact remote-only uris", () => {
    const [compacted] = compactAll([
      assistantWithParts([
        {
          kind: "tool",
          messageId: "m-1",
          partId: "p-inline-remote",
          callId: "p-inline-remote",
          tool: "analytics.plot",
          toolType: "generic",
          status: "completed",
          resultContent: [
            {
              kind: "file",
              file: {
                name: "Chart",
                mime: "image/png",
                uri: "https://example.com/chart.png",
                downloadUri: "data:image/png;base64,AAAA",
              },
            },
            {
              kind: "file",
              file: {
                name: "RemoteOnly",
                mime: "image/png",
                uri: "https://example.com/link-only.png",
              },
            },
          ],
        },
      ]),
    ]);
    expect(compacted?.role).toBe("assistant");
    if (compacted?.role !== "assistant") return;
    const part = compacted.parts[0];
    expect(part?.kind).toBe("tool");
    if (part?.kind !== "tool") return;
    expect(part.detailsOmitted).toEqual({ output: true });
    expect(part.resultContent).toEqual([
      { kind: "file", file: { name: "Chart", mime: "image/png" } },
      {
        kind: "file",
        file: {
          name: "RemoteOnly",
          mime: "image/png",
          uri: "https://example.com/link-only.png",
        },
      },
    ]);
  });

  test("keeps the whole output of a Routine tool, because its row and card parse it", () => {
    const part: AgentToolPart = {
      kind: "tool",
      messageId: "m-1",
      partId: "p-routine",
      callId: "p-routine",
      tool: "mcp__openducktor__odt_create_routine",
      toolType: "workflow",
      status: "completed",
      output: JSON.stringify({
        routine: { name: "Morning review", prompt: "Review. ".repeat(200) },
      }),
    };
    expect(compactAll([assistantWithParts([part], "")])[0]?.parts).toEqual([part]);
  });
});
