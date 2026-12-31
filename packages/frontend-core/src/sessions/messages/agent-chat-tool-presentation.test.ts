import { describe, expect, test } from "bun:test";
import { createToolMeta as meta } from "../../test-support/agent-chat-transcript-fixtures";
import type { AgentToolData, PullRequest } from "@openducktor/contracts";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import {
  buildComputerUsePresentation,
  buildQuestionDetailEntries,
  formatToolInput,
  hasFileEditChanges,
  readToolDetailAvailability,
  readToolFileEdits,
  readRegularToolTiming,
  readWorkflowToolCard,
  readQuestionAnswerChoices,
  readQuestionAnswerEntries,
  readQuestionAnswerText,
  readToolCallName,
  readToolDetailsHeading,
  regularToolLineName,
  resolveRegularToolSummary,
  toolResultContentEntries,
  workflowToolStatusLabel,
} from "./agent-chat-tool-presentation";
import { TOOL_CALL_FAILED_MESSAGE } from "./tool-call-error";

describe("tool presentation", () => {
  test("summarizes subagent tools without exposing wire data in the transcript", () => {
    const model = {
      runtimeKind: "claude",
      runtimeProfileId: "claude",
      providerId: "claude",
      modelId: "haiku",
    };
    const summary = (tool: string, output: AgentToolData, input: AgentToolData = {}) => {
      const raw = JSON.stringify(output);
      return resolveRegularToolSummary(
        meta({ tool, toolType: "generic", input, output: raw, preview: raw }),
        raw,
      ).text;
    };
    expect(
      summary(
        "openducktor_odt_list_subagent_models",
        {
          models: [{ ...model, modelName: "Haiku", profileName: "Default" }],
          remaining: 2,
          nextCursor: "next",
        },
        { query: "Haiku" },
      ),
    ).toBe("Haiku · 1 model · 2 more");
    expect(
      summary("odt_list_subagent_models", {
        models: [],
        remaining: 0,
        problem: { reason: "Claude is unavailable.", correction: "Start Claude." },
      }),
    ).toBe("Claude is unavailable.");
    expect(
      summary("mcp__openducktor__odt_get_subagent", {
        model,
        subagentId: "child",
        runId: "run",
        title: "Check addition",
        status: "waiting",
        startedAt: "2026-12-01T10:00:00Z",
        waitingFor: ["descendants"],
        pendingInput: [],
        questions: [],
      }),
    ).toBe("Check addition · Waiting");
    expect(
      summary("odt_list_subagent_models", {
        models: [{ ...model, efforts: ["low", "high"] }],
        remaining: 0,
      }),
    ).toBe("1 model");
    expect(summary("odt_get_subagent", { title: "Review", status: "active" })).toBe(
      "Review · Running",
    );
    expect(
      summary("odt_answer_subagent_question", { answered: true }, { answers: [["Blue"]] }),
    ).toBe("");
    expect(summary("odt_stop_subagent", { stopped: true })).toBe("");
  });

  test("previews the error of a failed call, and shows the cancel text when the summary is empty", () => {
    expect(
      resolveRegularToolSummary(
        meta({ status: "error", input: { command: "ls" }, error: "boom" }),
        "",
      ),
    ).toEqual({ text: "ls", errorPreview: "boom" });
    expect(
      resolveRegularToolSummary(
        meta({ tool: "unknown_tool", toolType: "generic", status: "error" }),
        "",
      ),
    ).toEqual({ text: "", errorPreview: TOOL_CALL_FAILED_MESSAGE });
    expect(
      resolveRegularToolSummary(
        meta({
          tool: "unknown_tool",
          toolType: "generic",
          status: "error",
          metadata: { backgroundTaskStatus: "stopped" },
        }),
        "",
      ),
    ).toEqual({ text: "Tool cancelled", errorPreview: null });
  });

  describe("readWorkflowToolCard", () => {
    const envelope = JSON.stringify({
      ok: false,
      error: {
        code: "ODT_HOST_BRIDGE_ERROR",
        message: "Task task-1 already has pull request #141.",
      },
    });
    const pullRequest: PullRequest = {
      providerId: "github",
      number: 141,
      url: "https://github.com/acme/fairnest/pull/141",
      state: "open",
      createdAt: "2026-11-06T21:09:17Z",
      updatedAt: "2026-11-06T21:09:17Z",
    };
    const card = (
      overrides: Partial<ToolMeta>,
      odtTool:
        | "odt_apply_workflow_event"
        | "odt_set_pull_request"
        | "odt_update_task"
        | null = "odt_set_pull_request",
    ) =>
      readWorkflowToolCard({
        meta: meta({ tool: odtTool ?? "set_spec", toolType: "workflow", ...overrides }),
        odtTool,
        displayName: "Tool Name",
      });
    const event = (input: NonNullable<ToolMeta["input"]>) =>
      card({ input }, "odt_apply_workflow_event");

    test("titles a workflow event call with its event in title case words and opens its note", () => {
      const note = "- Facebook login works.";
      expect(event({ taskId: "task-1", eventId: "build-completed", note })).toMatchObject({
        title: "Build Completed",
        iconKind: "workflow",
        note,
        pullRequest: null,
      });
      expect(event({ eventId: " build_blocked " }).title).toBe("Build Blocked");
      expect(event({ eventId: "qa" }).title).toBe("Qa");
      expect(event({})).toMatchObject({ title: "Tool Name", note: null });
    });

    test("shows the pull request of a completed set_pull_request call", () => {
      const pullRequestOf = (overrides: Partial<ToolMeta>) => card(overrides).pullRequest;
      expect(
        pullRequestOf({ output: JSON.stringify({ task: { id: "task-1" }, pullRequest }) }),
      ).toEqual(pullRequest);
      const { url: _url, ...withoutUrl } = pullRequest;
      expect(pullRequestOf({ output: JSON.stringify({ pullRequest: withoutUrl }) })).toBeNull();
      expect(pullRequestOf({ output: "not json" })).toBeNull();
      expect(
        pullRequestOf({ status: "running", output: JSON.stringify({ pullRequest }) }),
      ).toBeNull();
      expect(card({})).toMatchObject({ title: "Tool Name", iconKind: "git-pull-request" });
    });

    test("takes the icon of the editor part that a Workflow designer call changes", () => {
      expect(
        card({ tool: "mcp__openducktor_workflows__odt_edit_workflow_transitions" }, null),
      ).toMatchObject({ title: "Tool Name", iconKind: "transitions" });
    });

    test("shows nothing of its own for another tool", () => {
      for (const odtTool of ["odt_update_task", null] as const) {
        expect(
          card(
            {
              input: { eventId: "build-completed", note: "Done." },
              output: JSON.stringify({ pullRequest }),
            },
            odtTool,
          ),
        ).toMatchObject({ title: "Tool Name", iconKind: null, note: null, pullRequest: null });
      }
    });

    test("reads the message of an ODT error for the line under the header", () => {
      const error = { message: "Task task-1 already has pull request #141.", detail: envelope };
      expect(card({ status: "error", error: envelope }).error).toEqual(error);
      expect(card({ status: "error", output: envelope }).error).toEqual(error);
      expect(
        card({ status: "error", error: "build-blocked requires a note." }).error?.message,
      ).toBe("build-blocked requires a note.");
      expect(card({ input: { taskId: "task-1" }, output: '{"ok":true}' }).error).toBeNull();
    });
  });

  test("reads which detail sections a call has", () => {
    expect(readToolDetailAvailability(meta({ input: { command: "ls" }, output: "a" }))).toEqual({
      hasInput: true,
      hasOutput: true,
      hasError: false,
    });
    expect(readToolDetailAvailability(meta({ input: { command: "  " } })).hasInput).toBe(false);
  });

  test("names a pending call with an argument stream as preparing", () => {
    expect(regularToolLineName(meta({ status: "pending", inputStreaming: false }), "bash")).toBe(
      "Preparing bash",
    );
    expect(regularToolLineName(meta({ status: "pending", inputStreaming: true }), "bash")).toBe(
      "Preparing bash",
    );
    expect(regularToolLineName(meta({ status: "pending" }), "bash")).toBe("bash");
  });

  test("shows progress only while the arguments of a pending call stream", () => {
    const at = "2026-02-22T10:21:10.000Z";
    const complete = meta({ status: "pending", inputStreaming: false });
    expect(readRegularToolTiming(complete, at).isActive).toBe(false);
    expect(
      readRegularToolTiming(meta({ status: "pending", inputStreaming: true }), at).isActive,
    ).toBe(true);
  });

  test("shows no run time for a call that a policy blocked before it ran", () => {
    const timed = {
      status: "error" as const,
      startedAtMs: Date.parse("2026-02-22T10:21:00.000Z"),
      endedAtMs: Date.parse("2026-02-22T10:21:05.700Z"),
    };
    const at = "2026-02-22T10:21:10.000Z";
    expect(readRegularToolTiming(meta(timed), at).durationMs).toBe(5_700);
    expect(
      readRegularToolTiming(meta({ ...timed, denial: { source: "auto_review" } }), at).durationMs,
    ).toBeNull();
  });

  test("labels workflow phases and keeps no label for a completed call", () => {
    expect(workflowToolStatusLabel("executing")).toBe("RUNNING");
    expect(workflowToolStatusLabel("queued")).toBe("PREPARING");
    expect(workflowToolStatusLabel("completed")).toBeNull();
  });

  test("reports file edits without applied changes", () => {
    const edits = readToolFileEdits(
      meta({ tool: "edit", toolType: "file_edit", input: { filePath: "/repo/src/a.ts" } }),
      "/repo",
    );
    expect(edits.edits.map((edit) => edit.filePath)).toEqual(["src/a.ts"]);
    expect(edits.diffUnavailable).toBe(true);
  });

  test("shows the changes of an edit only when it has one, so a failed edit shows its input", () => {
    const input = { file_path: "/repo/src/a.ts", old_string: "one", new_string: "two" };
    const edit = (status: ToolMeta["status"]) =>
      meta({ tool: "Edit", toolType: "file_edit", status, input });

    expect(hasFileEditChanges(edit("completed"), "/repo")).toBe(true);
    expect(hasFileEditChanges(edit("error"), "/repo")).toBe(false);
  });

  test("formats input with paths relative to the working directory", () => {
    expect(formatToolInput({ filePath: "/repo/src/a.ts" }, "/repo")).toContain('"src/a.ts"');
  });

  test("shows the answers of a question call, unless it failed or stopped without an answer", () => {
    const question = (status: ToolMeta["status"], answers: string[][]) =>
      meta({
        tool: "question",
        toolType: "question",
        status,
        input: { questions: [{ question: "First?" }, { question: "Second?" }] },
        metadata: { answers },
      });
    const prompts = (entries: ReturnType<typeof readQuestionAnswerEntries>) =>
      entries.map(({ detail }) => detail.prompt);

    expect(prompts(readQuestionAnswerEntries(question("running", [])))).toEqual([
      "First?",
      "Second?",
    ]);
    expect(readQuestionAnswerEntries(question("error", []))).toEqual([]);
    // A call that stopped after one answer keeps every question, so the reader sees what is missing.
    expect(prompts(readQuestionAnswerEntries(question("error", [["Yes"], []])))).toEqual([
      "First?",
      "Second?",
    ]);
  });

  test("keeps the key of a question when its answer comes, and keys equal prompts apart", () => {
    const question = (metadata: NonNullable<ToolMeta["metadata"]>) =>
      meta({
        tool: "question",
        toolType: "question",
        input: { questions: [{ question: "Deploy?" }, { question: "Deploy?" }] },
        metadata,
      });
    const keys = (entries: ReturnType<typeof buildQuestionDetailEntries>) =>
      entries.map(({ key }) => key);

    const before = keys(buildQuestionDetailEntries(question({})));
    const after = keys(buildQuestionDetailEntries(question({ answers: [["Yes"], ["No"]] })));

    expect(after).toEqual(before);
    expect(new Set(before).size).toBe(2);
  });

  test("hides the answer of a secret question, and keeps the answers of another question", () => {
    const question = (secret: boolean) =>
      buildQuestionDetailEntries(
        meta({
          tool: "request_user_input",
          toolType: "question",
          input: { questions: [{ question: "Token?", secret, options: [] }] },
          output: JSON.stringify({ answers: { token: { answers: ["[hidden]"] } } }),
        }),
      )[0]?.detail;
    const secret = question(true);
    const plain = question(false);
    if (!secret || !plain) throw new Error("expected one question");

    expect(secret.secret).toBe(true);
    expect(readQuestionAnswerText(secret)).toBe("Hidden answer");
    expect(readQuestionAnswerChoices(secret).customAnswers).toEqual([]);
    expect(readQuestionAnswerText(plain)).toBe("[hidden]");
  });

  test("splits the answers of a question into chosen options and written answers", () => {
    const choices = readQuestionAnswerChoices({
      prompt: "Which checks?",
      header: null,
      options: [
        { label: "Lint", description: null },
        { label: "Test", description: null },
      ],
      multiple: true,
      secret: false,
      answers: ["Lint", "Also run e2e, please"],
    });

    expect([...choices.selectedLabels]).toEqual(["Lint"]);
    expect(choices.customAnswers.map(({ value }) => value)).toEqual(["Also run e2e, please"]);
  });

  test("builds the Computer Use summary", () => {
    const presentation = buildComputerUsePresentation(
      meta({
        toolType: "computer_use",
        computerUse: {
          action: "Click",
          images: [{ mimeType: "image/png", dataBase64: "AAAA" }],
        },
      }),
    );
    expect(presentation.actionTitle).toBe("Click");
    expect(presentation.screenshotLabel).toBe("Screenshot");
    expect(presentation.hasDetails).toBe(false);
  });
});

describe("readToolCallName", () => {
  test("gives the calls that each runtime names in its own way one common name", () => {
    expect(readToolCallName(meta({ tool: "Bash", toolType: "bash" }), "Bash")).toBe("bash");
    expect(readToolCallName(meta({ tool: "shell", toolType: "bash" }), "shell")).toBe("bash");
    // Codex runs its file lookups as shell commands.
    const lookup = meta({ tool: "read", toolType: "read", input: { command: "cat a.ts" } });
    expect(readToolCallName(lookup, "read")).toBe("bash");
    for (const tool of ["Edit", "Write", "apply_patch"]) {
      expect(readToolCallName(meta({ tool, toolType: "file_edit" }), tool)).toBe("edit");
    }
    expect(readToolCallName(meta({ tool: "Read", toolType: "read" }), "Read")).toBe("Read");
  });

  test("names a question tool Question", () => {
    const question = meta({ tool: "AskUserQuestion", toolType: "question" });
    expect(readToolCallName(question, "AskUserQuestion")).toBe("Question");
  });
});

describe("readToolDetailsHeading", () => {
  test("names the workflow tool and its event, and keeps the line breaks of the note", () => {
    const event = meta({
      tool: "odt_apply_workflow_event",
      toolType: "workflow",
      input: {
        taskId: "task-1",
        eventId: "build-completed",
        note: "Login works.\nDesign adjustments: none.\n\n- one\n- two\n```sh\nbun test\nbun lint\n```",
      },
    });
    const presentation = {
      kind: "workflow",
      displayName: "Workflow Event",
      odtTool: "odt_apply_workflow_event",
    } as const;

    expect(readToolDetailsHeading(event, presentation)).toEqual({
      title: "Workflow Event · Build Completed",
      iconKind: "workflow",
      note: "Login works.  \nDesign adjustments: none.\n\n- one  \n- two  \n```sh\nbun test\nbun lint\n```",
    });
    // A tool whose card has no title of its own keeps the name of the tool.
    const pullRequest = meta({ tool: "odt_set_pull_request", toolType: "workflow" });
    expect(
      readToolDetailsHeading(pullRequest, {
        kind: "workflow",
        displayName: "Set Pull Request",
        odtTool: "odt_set_pull_request",
      }).title,
    ).toBe("Set Pull Request");
  });

  test("names the tool and the artifact code of an artifact call", () => {
    const artifact = meta({
      tool: "odt_set_task_artifact",
      toolType: "workflow",
      input: { taskId: "task-1", code: "spec" },
    });
    expect(
      readToolDetailsHeading(artifact, {
        kind: "artifact",
        displayName: "Set Artifact",
        operation: "set",
      }),
    ).toEqual({ title: "Set Artifact · spec", iconKind: null, note: null });
    expect(
      readToolDetailsHeading(meta({ tool: "read", toolType: "read" }), {
        kind: "regular",
        displayName: "read",
      }),
    ).toEqual({ title: "read", iconKind: null, note: null });
  });
});

describe("toolResultContentEntries", () => {
  test("pretty-prints JSON text blocks while keeping plain text and files intact", () => {
    const entries = toolResultContentEntries([
      { kind: "text", text: '{"task":{"id":"task-1"}}' },
      { kind: "text", text: "plain output" },
      { kind: "file", file: { name: "shot.png", mime: "image/png", uri: "file:///shot.png" } },
    ]);

    expect(entries.map(({ value }) => value)).toEqual([
      { kind: "text", text: '{\n  "task": {\n    "id": "task-1"\n  }\n}' },
      { kind: "text", text: "plain output" },
      { kind: "file", file: { name: "shot.png", mime: "image/png", uri: "file:///shot.png" } },
    ]);
  });

  test("falls back to formatted output when content is absent or empty", () => {
    const compact = '{"ok":true}';
    const formatted = '{\n  "ok": true\n}';

    expect(toolResultContentEntries(undefined, compact).map(({ value }) => value)).toEqual([
      { kind: "text", text: formatted },
    ]);
    expect(toolResultContentEntries([], compact).map(({ value }) => value)).toEqual([
      { kind: "text", text: formatted },
    ]);
    expect(toolResultContentEntries(undefined, undefined)).toEqual([]);
  });
});
