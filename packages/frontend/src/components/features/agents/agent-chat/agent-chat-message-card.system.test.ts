import { describe, expect, test } from "bun:test";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildSessionPolicyNoticeMessage } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/session-notice-messages";
import {
  createMessageCardElement,
  LONG_TRANSCRIPT_SAMPLE,
} from "./agent-chat-message-card-test-harness";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

describe("AgentChatMessageCard system messages", () => {
  test("shows the runtime direction and omitted context on the handoff marker", () => {
    const contextNote = "Some earlier context was omitted.";
    const { getByText } = render(
      createMessageCardElement({
        message: {
          id: "handoff",
          role: "system",
          content: `Claude to OpenCode. ${contextNote}`,
          timestamp: "2026-10-05T10:00:00Z",
          timestampIsApproximate: true,
          meta: {
            kind: "session_notice",
            tone: "info",
            reason: "runtime_handoff",
            title: "Handoff",
            direction: { from: "claude", to: "opencode" },
            contextNote,
          },
        },
      }),
    );

    expect(getByText("Handoff")).toBeTruthy();
    expect(
      getByText("Claude").compareDocumentPosition(getByText("OpenCode")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(getByText(contextNote)).toBeTruthy();
  });

  test("renders a Claude permission mismatch as a warning card", () => {
    const content =
      "Claude permission mode 'auto' was requested, but Claude reports 'default'. Check your Claude permission settings.";
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildSessionPolicyNoticeMessage(
          "2026-10-05T10:00:00Z",
          content,
          "policy",
          "claude",
        ),
      }),
    );

    expect(html).toContain("border-warning-border");
    expect(html).toContain("bg-warning-surface");
    expect(html).toContain("text-warning-surface-foreground");
    expect(html).toContain("Claude permission mode mismatch");
    expect(html).toContain("Check your Claude permission settings.");
    expect(html).not.toContain("<details");
  });

  test("renders user-stopped session notices as cancelled cards", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: {
          id: "session-notice-stopped",
          role: "system",
          content: "Session stopped at your request.",
          timestamp: "2026-02-22T10:21:45.000Z",
          meta: {
            kind: "session_notice",
            tone: "cancelled",
            reason: "user_stopped",
            title: "Stopped",
          },
        },
      }),
    );

    expect(html).toContain("border-cancelled-border");
    expect(html).toContain("bg-cancelled-tint");
    expect(html).toContain("Session stopped at your request.");
    expect(html).toContain("Stopped");
    expect(html).not.toContain("border-destructive-border");
    expect(html).not.toContain(">System<");
    expect(html).not.toContain("<details");
  });

  test("wraps long unbroken session notice prose", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: {
          id: "session-notice-long-token",
          role: "system",
          content: LONG_TRANSCRIPT_SAMPLE,
          timestamp: "2026-02-22T10:21:46.000Z",
          meta: {
            kind: "session_notice",
            tone: "info",
            reason: "session_compacted",
            title: "Notice",
          },
        },
      }),
    );

    expect(html).toContain(LONG_TRANSCRIPT_SAMPLE);
    expect(html).toContain("whitespace-pre-wrap break-words leading-6 text-inherit");
  });

  test("renders session error notices as destructive cards", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: {
          id: "session-notice-error",
          role: "system",
          content: "Our servers are currently overloaded. Please try again later.",
          timestamp: "2026-02-22T10:21:50.000Z",
          meta: {
            kind: "session_notice",
            tone: "error",
            reason: "session_error",
            title: "Error",
          },
        },
      }),
    );

    expect(html).toContain("border-destructive-border");
    expect(html).toContain("bg-destructive-tint");
    expect(html).toContain("Our servers are currently overloaded. Please try again later.");
    expect(html).toContain("Error");
    expect(html).toContain('data-notification-attention-kind="error"');
    expect(html).toContain('data-notification-attention-id="2026-02-22T10:21:50.000Z"');
    expect(html).not.toContain("border-cancelled-border");
    expect(html).not.toContain(">System<");
    expect(html).not.toContain("<details");
  });

  test("uses an explicit attention ID for a post-start send failure", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: {
          id: "session-notice-post-start-error",
          role: "system",
          content: "Failed to send message: runtime unavailable",
          timestamp: "2026-02-22T10:21:51.000Z",
          meta: {
            kind: "session_notice",
            tone: "error",
            reason: "session_error",
            title: "Error",
            attentionId: "launch-post-error",
          },
        },
      }),
    );

    expect(html).toContain('data-notification-attention-id="launch-post-error"');
    expect(html).not.toContain('data-notification-attention-id="2026-02-22T10:21:51.000Z"');
  });

  test("keeps the system prompt searchable with lazy Markdown", async () => {
    const label = "Show system prompt";
    const prefix = "System prompt:\n\n";
    const rendered = render(
      createMessageCardElement({
        message: {
          id: "sys-1",
          role: "system",
          content: `${prefix}Always **validate tool inputs** before execution.`,
          timestamp: "2026-02-22T10:22:00.000Z",
        },
      }),
    );

    try {
      const summary = rendered.getByText(label, { selector: "summary" });
      const disclosure = summary.closest("details");
      expect(disclosure?.open).toBe(false);
      expect(disclosure?.textContent).toContain(
        "Always **validate tool inputs** before execution.",
      );
      expect(disclosure?.querySelector("strong")).toBeNull();

      if (!disclosure) throw new Error("Expected the system disclosure");
      await act(async () => {
        disclosure.open = true;
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(disclosure.querySelector("strong") === null).toBe(true);
      expect(disclosure.textContent).toContain("Always **validate tool inputs** before execution.");
      await act(async () => {
        disclosure.open = false;
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      fireEvent.click(summary);
      await waitFor(() => {
        expect(disclosure?.open).toBe(true);
        expect(disclosure?.querySelector("strong")?.textContent).toBe("validate tool inputs");
      });
      expect(disclosure?.querySelector("p")?.textContent).toBe(
        "Always validate tool inputs before execution.",
      );

      fireEvent.click(summary);
      await waitFor(() => {
        expect(disclosure?.open).toBe(false);
        expect(disclosure?.textContent).toContain(
          "Always **validate tool inputs** before execution.",
        );
        expect(disclosure?.querySelector("strong")).toBeNull();
      });

      fireEvent.click(summary);
      await waitFor(() => {
        expect(disclosure?.querySelector("strong")?.textContent).toBe("validate tool inputs");
      });
      expect(disclosure?.querySelector("p")?.textContent).toBe(
        "Always validate tool inputs before execution.",
      );
    } finally {
      rendered.unmount();
    }
  });

  test("keeps closed system prose searchable and wraps it when opened", async () => {
    const rendered = render(
      createMessageCardElement({
        message: {
          id: "system-long-token",
          role: "system",
          content: LONG_TRANSCRIPT_SAMPLE,
          timestamp: "2026-02-22T10:22:01.000Z",
        },
      }),
    );

    try {
      const disclosure = rendered.container.querySelector("details");
      expect(disclosure?.open).toBe(false);
      expect(disclosure?.textContent).toContain(LONG_TRANSCRIPT_SAMPLE);
      expect(disclosure?.querySelector("p")).toBeNull();
      fireEvent.click(rendered.getByText("Show system message", { selector: "summary" }));
      await waitFor(() => {
        expect(rendered.container.querySelector("p")?.textContent).toBe(LONG_TRANSCRIPT_SAMPLE);
      });
      expect(rendered.container.querySelector("p")?.className).toContain(
        "whitespace-pre-wrap break-words leading-6 text-foreground",
      );
    } finally {
      rendered.unmount();
    }
  });

  test("folds a titled system message under its title", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildMessage("system", "The plugin reloaded its tools.", {
          id: "system-titled",
          timestamp: "2026-02-22T10:22:01.000Z",
          meta: { kind: "system", title: "Plugin reloaded" },
        }),
      }),
    );
    expect(html).toContain("<summary");
    expect(html).toContain("Plugin reloaded</summary>");
    expect(html).not.toContain("Show system message");
  });

  test("renders subagent cards without the shared System header", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildMessage("system", "Subagent (build): review changes", {
          id: "subagent-1",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "part-subagent-1",
            correlationKey: "part:assistant-task-tool-running:subtask-a",
            status: "completed",
            agent: "build",
            description: "review changes [commit|branch|pr], defaults to uncommitted",
            externalSessionId: "session-child-1",
            startedAtMs: 1_000,
            endedAtMs: 120_000,
          },
        }),
      }),
    );

    expect(html).not.toContain(">System<");
    expect(html).not.toContain("RUNNING");
    expect(html).toContain("Completed");
    expect(html).toContain("review changes [commit|branch|pr], defaults to uncommitted");
  });

  test("wraps long unbroken subagent summary prose", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildMessage("system", "Subagent (build): long token", {
          id: "subagent-long-summary",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "part-subagent-long-summary",
            correlationKey: "part:assistant-task-tool-completed:subtask-long-summary",
            status: "completed",
            agent: "build",
            description: LONG_TRANSCRIPT_SAMPLE,
            externalSessionId: "session-child-long-summary",
            startedAtMs: 1_000,
            endedAtMs: 120_000,
          },
        }),
      }),
    );

    expect(html).toContain(LONG_TRANSCRIPT_SAMPLE);
    expect(html).toContain("whitespace-pre-wrap break-words text-sm text-muted-foreground");
  });

  test("renders the subagent transcript action when a transcript target is available", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildMessage("system", "Subagent (build): review changes", {
          id: "subagent-with-transcript-1",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "claude-subagent:child-agent-1",
            correlationKey: "session:assistant-1:session-parent::claude-subagent::child-agent-1",
            status: "completed",
            agent: "build",
            description: "review changes",
            externalSessionId: "session-parent::claude-subagent::child-agent-1",
            startedAtMs: 1_000,
            endedAtMs: 120_000,
          },
        }),
        sessionIdentity: {
          runnerId: TEST_RUNNER_ID,
          runtimeKind: "claude",
          workingDirectory: "/repo",
        },
        transcriptDialog: {
          openSessionTranscript: () => {},
          closeSessionTranscript: () => {},
          registerFileSaveHandler: () => () => {},
        },
      }),
    );

    expect(html).toContain('aria-label="View subagent session"');
    expect(html).toContain("Subagent session");
  });

  test("renders a loader instead of duration for running subagent cards", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildMessage("system", "Subagent (build): review changes", {
          id: "subagent-running-1",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "part-subagent-running-1",
            correlationKey: "part:assistant-task-tool-running:subtask-b",
            status: "running",
            agent: "build",
            description: "review changes [commit|branch|pr], defaults to uncommitted",
            externalSessionId: "session-child-2",
            startedAtMs: 1_000,
          },
        }),
      }),
    );

    expect(html).toContain("Running");
    expect(html).toContain("lucide-loader-circle");
    expect(html).not.toContain("1m");
    expect(html).not.toContain("59s");
  });

  test("renders running subagent cards as waiting when child session has pending approval", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildMessage("system", "Subagent (build): review changes", {
          id: "subagent-waiting-1",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "part-subagent-waiting-1",
            correlationKey: "part:assistant-task-tool-running:subtask-permission",
            status: "running",
            agent: "build",
            description: "review changes [commit|branch|pr], defaults to uncommitted",
            externalSessionId: "session-child-waiting",
            startedAtMs: 1_000,
          },
        }),
        subagentPendingApprovalCount: 1,
      }),
    );

    expect(html).toContain("Waiting for input");
    expect(html).not.toContain("lucide-loader-circle");
    expect(html).not.toContain("Running");
  });

  test("renders running subagent cards as waiting when child session has pending question", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildMessage("system", "Subagent (build): answer prompt", {
          id: "subagent-waiting-question-1",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "part-subagent-waiting-question-1",
            correlationKey: "part:assistant-task-tool-running:subtask-question",
            status: "running",
            agent: "build",
            description: "answer prompt",
            externalSessionId: "session-child-question",
            startedAtMs: 1_000,
          },
        }),
        subagentPendingQuestionCount: 1,
      }),
    );

    expect(html).toContain("Waiting for input");
    expect(html).not.toContain("lucide-loader-circle");
    expect(html).not.toContain("Running");
  });

  test("keeps terminal subagent status when child session still has stale pending approval", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildMessage("system", "Subagent (build): review changes", {
          id: "subagent-completed-stale-permission-1",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "part-subagent-completed-stale-permission-1",
            correlationKey: "part:assistant-task-tool-completed:subtask-permission",
            status: "completed",
            agent: "build",
            description: "review changes [commit|branch|pr], defaults to uncommitted",
            externalSessionId: "session-child-completed",
            startedAtMs: 1_000,
            endedAtMs: 120_000,
          },
        }),
        subagentPendingApprovalCount: 1,
      }),
    );

    expect(html).toContain("Completed");
    expect(html).not.toContain("Waiting for input");
    expect(html).toContain("1m59s");
  });

  test("renders cancelled subagent cards with terminal duration", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildMessage("system", "Subagent (build): review changes", {
          id: "subagent-cancelled-1",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "part-subagent-cancelled-1",
            correlationKey: "part:assistant-task-tool-cancelled:subtask-c",
            status: "cancelled",
            agent: "build",
            description: "review changes [commit|branch|pr], cancelled by user",
            externalSessionId: "session-child-3",
            startedAtMs: 1_000,
            endedAtMs: 120_000,
          },
        }),
      }),
    );

    expect(html).toContain("Cancelled");
    expect(html).toContain("review changes [commit|branch|pr], cancelled by user");
    expect(html).toContain("1m59s");
  });

  test("renders failed subagent cards with runtime error details", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildMessage("system", "Subagent (explorer): read file", {
          id: "subagent-error-1",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "part-subagent-error-1",
            correlationKey: "part:assistant-task-tool-error:subtask-error",
            status: "error",
            agent: "explorer",
            description: "Read the file at ~/maxsky5.omp.json",
            error: "Timed out after 5m while waiting for permission.",
            externalSessionId: "session-child-error",
            startedAtMs: 1_000,
            endedAtMs: 301_000,
          },
        }),
      }),
    );

    expect(html).toContain("Failed");
    expect(html).toContain("Read the file at ~/maxsky5.omp.json");
    expect(html).toContain("Timed out after 5m while waiting for permission.");
  });

  test("wraps long unbroken subagent error prose", () => {
    const html = renderToStaticMarkup(
      createMessageCardElement({
        message: buildMessage("system", "Subagent (explorer): long error", {
          id: "subagent-long-error",
          timestamp: "2026-02-22T10:49:37.000Z",
          meta: {
            kind: "subagent",
            partId: "part-subagent-long-error",
            correlationKey: "part:assistant-task-tool-error:subtask-long-error",
            status: "error",
            agent: "explorer",
            description: "Read a file",
            error: LONG_TRANSCRIPT_SAMPLE,
            externalSessionId: "session-child-long-error",
            startedAtMs: 1_000,
            endedAtMs: 301_000,
          },
        }),
      }),
    );

    expect(html).toContain(LONG_TRANSCRIPT_SAMPLE);
    expect(html).toContain("whitespace-pre-wrap break-words text-sm font-medium text-destructive");
  });

  test("shows formatted reasoning in the transcript without a disclosure or copy button", async () => {
    const view = render(
      createMessageCardElement({
        message: {
          id: "thinking-1",
          role: "thinking",
          content: "Inspect the **diff** before applying.\n\n- Keep markdown output",
          timestamp: "2026-02-22T10:22:15.000Z",
          meta: {
            kind: "reasoning",
            partId: "part-thinking-1",
            completed: true,
          },
        },
      }),
    );

    expect(view.getByText("Thinking:")).toBeDefined();
    expect(await view.findByText("diff", { selector: "strong" })).toBeDefined();
    expect(view.getByRole("listitem").textContent).toBe("Keep markdown output");
    expect(view.container.querySelector("details, time")).toBeNull();
    expect(view.queryByTestId("copy-assistant-message-content")).toBeNull();
  });
});
