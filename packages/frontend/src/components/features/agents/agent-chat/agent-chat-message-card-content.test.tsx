import { describe, expect, mock, test } from "bun:test";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  formatMessageContextText,
  formatSessionLink,
  SUBAGENT_RESULTS_HEADER,
  type SessionDirectoryEntry,
} from "@openducktor/contracts";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { MemoryRouter } from "react-router";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { QueryProvider } from "@/test-utils/query-provider";
import { createWorkspaceRecordFixture } from "@/test-utils/shared-test-fixtures";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { formatBrowserAnnotationsMessage } from "@/features/browser-annotations/browser-annotation-message";
import {
  buildAnnotation,
  buildCapture,
} from "@/features/browser-annotations/browser-annotation-test-support";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { MessageBody } from "./agent-chat-message-card-content";
import { formatCitationsBlock } from "@openducktor/frontend-core/citations/chat-citation-block";
import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import { ChatCitationNavigatorContext } from "@/features/chat-citations/chat-citation-navigator";
import { createCitationNavigator } from "@/features/chat-citations/citation-navigator";

const WORKSPACE = {
  workspaceId: "ws-1",
  workspaceName: "Repo",
  checkout: testWorkspaceRecordCheckout("/repo"),
};
import { createMessageCardElement } from "./agent-chat-message-card-test-harness";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import { buildMessage } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";

const createAssistantMessage = (content: string): AgentChatMessage => ({
  id: "assistant-streaming-markdown",
  role: "assistant",
  content,
  timestamp: "2026-08-31T09:37:00.000Z",
  meta: {
    kind: "assistant",
    agentRole: "build",
    isFinal: false,
  },
});

const createMessageBody = (content: string) =>
  createElement(MessageBody, {
    message: createAssistantMessage(content),
    modelCatalog: null,
    sessionRuntimeKind: null,
    parentSession: null,
    assistantAccentColor: undefined,
    isStreamingAssistantMessage: true,
    timeLabel: "",
    systemPromptBody: "",
    sessionWorkingDirectory: null,
    toolCallPresentation: null,
  });

const createReasoningMessageBody = (content: string) =>
  createElement(MessageBody, {
    message: {
      ...createAssistantMessage(content),
      role: "thinking",
      meta: {
        kind: "reasoning",
        partId: "reasoning-streaming-markdown",
        completed: false,
      },
    },
    modelCatalog: null,
    sessionRuntimeKind: null,
    parentSession: null,
    assistantAccentColor: undefined,
    isStreamingAssistantMessage: false,
    timeLabel: "",
    systemPromptBody: "",
    sessionWorkingDirectory: null,
    toolCallPresentation: null,
  });

const createUserMessageBody = (text: string) =>
  createElement(MessageBody, {
    message: {
      id: "user-annotations",
      role: "user",
      content: text,
      timestamp: "2026-10-16T21:00:00.000Z",
      meta: { kind: "user", state: "read", parts: [{ kind: "text", text }] },
    },
    modelCatalog: null,
    sessionRuntimeKind: null,
    parentSession: null,
    assistantAccentColor: undefined,
    isStreamingAssistantMessage: false,
    timeLabel: "",
    systemPromptBody: "",
    sessionWorkingDirectory: null,
    toolCallPresentation: null,
  });

describe("MessageBody", () => {
  test.each([
    {
      name: "Plan entry reminders",
      content: `<system-reminder>
You are in Plan mode. Discuss the plan with the user directly in the conversation. Do not create or update plan files unless the user explicitly asks you to; when they do, write them only in:
/home/user/.opencode/plan

Do not modify any other files or ask a subagent to do so.

You remain in Plan mode until the user switches agents. If the user asks you to implement changes, do not do so. Tell them they need to switch agents.
</system-reminder>`,
    },
    {
      name: "Plan exit reminders",
      content: `<system-reminder>
You are NO LONGER in Plan mode. The previous Plan restrictions no longer apply. Any Plan mode instructions from earlier in this conversation are no longer active.
</system-reminder>`,
    },
    {
      name: "unclassified system text",
      content: "Keep **literal** text.\n\n<runtime-note>\n  Preserve the spaces.\n</runtime-note>",
    },
  ])("shows the full text of $name when the system disclosure opens", async ({ content }) => {
    const rendered = render(createMessageCardElement({ message: buildMessage("system", content) }));

    try {
      const summary = rendered.getByText("Show system message", { selector: "summary" });
      const disclosure = summary.closest("details");
      expect(disclosure?.open).toBe(false);
      expect(disclosure?.querySelector("p")).toBeNull();

      fireEvent.click(summary);

      await waitFor(() => {
        expect(disclosure?.open).toBe(true);
        expect(disclosure?.querySelector("p")?.textContent).toBe(content);
      });
    } finally {
      rendered.unmount();
    }
  });

  test.each([CODEX_RUNTIME_DESCRIPTOR, CLAUDE_RUNTIME_DESCRIPTOR])(
    "keeps $kind system text outside the OpenCode disclosure",
    (runtime) => {
      const content = "<system-reminder>Keep this system text visible.</system-reminder>";
      const rendered = render(
        createMessageCardElement({
          message: buildMessage("system", content),
          sessionIdentity: {
            runnerId: TEST_RUNNER_ID,
            externalSessionId: "parent",
            runtimeKind: runtime.kind,
            workingDirectory: "/repo",
          },
          runtimePresentation: resolveAgentChatRuntimePresentation({
            runtimeDefinitions: [runtime],
            runtimeKind: runtime.kind,
          }),
        }),
      );

      try {
        expect(rendered.container.querySelector("details")).toBeNull();
        expect(rendered.container.querySelector("p")?.textContent).toBe(content);
      } finally {
        rendered.unmount();
      }
    },
  );

  test("keeps user reminder text outside the system disclosure", () => {
    const rendered = render(
      createMessageCardElement({
        message: buildMessage("user", "You are in Plan mode. Keep this user text visible."),
      }),
    );

    try {
      expect(rendered.container.querySelector("details")).toBeNull();
      expect(rendered.container.textContent).toContain(
        "You are in Plan mode. Keep this user text visible.",
      );
    } finally {
      rendered.unmount();
    }
  });

  test("shows the browser annotations of a user message as chips, not as their text", async () => {
    const elements = buildCapture().elements.map((element) => ({ ...element, source: null }));
    const block = formatBrowserAnnotationsMessage(
      [buildAnnotation({ comment: "Make it blue" }), buildAnnotation({ number: 2, elements })],
      "/repo",
    );
    const rendered = render(createUserMessageBody(`Fix these.\n\n${block}`));

    const chips = rendered.getAllByTestId("feedback-chip");
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "Settings #1Make it blue",
      "Settings #2Make the save button blue.",
    ]);
    expect(rendered.container.textContent).toContain("Fix these.");
    expect(rendered.container.textContent).not.toContain("browser_annotations");

    fireEvent.click(
      rendered.getByRole("button", { name: /Page annotation on .* #1: Make it blue/ }),
    );
    const details = await rendered.findByTestId("comment-card");
    // A sent annotation names its element as the pending annotation did.
    expect(details.textContent).toContain('button "Save"');
    expect(details.textContent).toContain("save-button.tsx:12");
  });

  test("shows the diff comments of a user message as chips, not as their Markdown", async () => {
    const block = [
      "## Git Diff Comments",
      "### Comment 1\nFile: `src/auth.ts`\nDiff: uncommitted changes\nChange: added\nLines: 4-5\nContext:\n```ts\n4 | const a = 1;\n5 | const b = 2;\n```\nInstruction: Merge these.",
    ].join("\n\n");
    const rendered = render(createUserMessageBody(`Please fix.\n\n${block}`));

    expect(rendered.getByTestId("feedback-chip").textContent).toBe("auth.ts:4–5Merge these.");
    expect(rendered.container.textContent).toContain("Please fix.");
    expect(rendered.container.textContent).not.toContain("Git Diff Comments");
    fireEvent.click(rendered.getByRole("button", { name: /Diff comment on auth.ts:4–5/ }));
    const details = await rendered.findByTestId("comment-card");
    expect(details.textContent).toContain("const b = 2;");
    expect(details.textContent).toContain("Merge these.");
  });

  test("shows the quote and comment of a sent citation and opens its source", async () => {
    const citation = {
      source: { kind: "reply" as const, messageId: "msg-1", textIndex: 0 },
      selector: { quote: "Run the migration twice.", occurrence: 0 },
      markdown: "Run the migration twice.",
      comment: "Why twice?",
    };
    const open = mock((_citation: SentChatCitation, onUnavailable: () => void) => onUnavailable());
    const navigator = {
      ...createCitationNavigator({ show: () => null, scrollContainer: () => null }),
      open,
    };
    const rendered = render(
      createElement(
        ChatCitationNavigatorContext,
        { value: navigator },
        createUserMessageBody(`Explain this.\n\n${formatCitationsBlock([citation])}`),
      ),
    );

    expect(rendered.getByTestId("feedback-chip").textContent).toBe("Agent messageWhy twice?");
    expect(rendered.container.textContent).toContain("Explain this.");
    expect(rendered.container.textContent).not.toContain("cited_passages");
    fireEvent.click(
      rendered.getByRole("button", { name: /Comment on Agent message: Why twice\?/ }),
    );
    const details = await rendered.findByTestId("comment-card");
    expect(details.textContent).toContain("Run the migration twice.");
    fireEvent.click(rendered.getByRole("button", { name: "Show in source" }));
    expect(open).toHaveBeenCalledWith(citation, expect.any(Function));
    expect(rendered.getByRole("status").textContent).toContain(
      "The original passage is unavailable.",
    );
  });

  test("renders the child's reply as Markdown and keeps the launch title literal", () => {
    const result = {
      subagentId: "review",
      runId: "first",
      title: "**Review**",
      outcome: "succeeded",
      answer: "**Actual:** `3`",
    };
    const text = formatMessageContextText({
      sender: { kind: "tools" },
      body: [{ kind: "text", text: SUBAGENT_RESULTS_HEADER + "\n" + JSON.stringify(result) }],
    });
    const { container } = render(createUserMessageBody(text));
    expect(container.textContent).toContain("**Review** finished.");
    expect(container.querySelector("strong")?.textContent).toBe("Actual:");
    expect(container.querySelector("code")?.textContent).toBe("3");
  });

  test("shows a session mention with the current title and a sender of another agent", async () => {
    const address = {
      workspaceId: "ws-1",
      kind: "workspace" as const,
      workspaceSessionId: "chat-7",
    };
    const entry: SessionDirectoryEntry = {
      sessionId: "chat:chat-7",
      link: formatSessionLink(address),
      address,
      workspaceName: "Workspace",
      displayName: "Release plan (renamed)",
      kind: "workspace",
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "codex",
      externalSessionId: "native-7",
      workingDirectory: "/repo",
      status: "idle",
      lastActivityAt: "2026-12-06T10:00:00.000Z",
      archived: false,
    };
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        hasCapability: () => true,
        client: {
          workspaceList: async () => [createWorkspaceRecordFixture({ workspaceId: "ws-1" })],
          sessionDirectoryList: async ({ sessionIds = [] }) => ({
            entries: [entry],
            nextCursor: null,
            total: 1,
            matches: Object.fromEntries(sessionIds.map((id) => [id, entry.sessionId])),
          }),
        },
      }),
    });
    const text = formatMessageContextText({
      sender: {
        kind: "session",
        sessionId: entry.sessionId,
        link: entry.link,
        displayName: "Release plan",
      },
      body: [
        { kind: "text", text: "Use " },
        { kind: "context", context: { kind: "session", session: address, title: "Release plan" } },
      ],
    });
    const rendered = render(
      <ActiveWorkspaceContext
        value={{ activeWorkspace: WORKSPACE, setActiveWorkspace: () => undefined }}
      >
        <MemoryRouter>
          <QueryProvider connection={connection}>{createUserMessageBody(text)}</QueryProvider>
        </MemoryRouter>
      </ActiveWorkspaceContext>,
    );

    // The line above the bubble names the sender by the chip of its session.
    expect(rendered.getByTestId("agent-message-sender").textContent).toContain("Message from");
    // The sender chip and the mention both show the current title.
    await waitFor(() =>
      expect(
        rendered.getAllByRole("button", { name: "Open session: Release plan (renamed)" }),
      ).toHaveLength(2),
    );
    expect(rendered.container.textContent).not.toContain("[OpenDucktor:");
  });

  test("renders the computer use card without a generic tool presentation", () => {
    const message: AgentChatMessage = {
      id: "cua-tool",
      role: "tool",
      content: "Tool cua_repl.js completed",
      timestamp: "2026-09-11T12:00:00.000Z",
      meta: {
        kind: "tool",
        partId: "cua-part",
        callId: "cua-call",
        tool: "cua_repl.js",
        toolType: "computer_use",
        status: "completed",
        computerUse: { action: "Inspect the editor", code: "await tab.click()" },
        output: "clicked",
      },
    };
    const rendered = render(
      createElement(MessageBody, {
        message,
        modelCatalog: null,
        sessionRuntimeKind: null,
        parentSession: null,
        assistantAccentColor: undefined,
        isStreamingAssistantMessage: false,
        timeLabel: "",
        systemPromptBody: "",
        sessionWorkingDirectory: null,
        toolCallPresentation: null,
      }),
    );

    try {
      expect(rendered.getByText("Computer Use")).toBeDefined();
      expect(rendered.getByText("Inspect the editor")).toBeDefined();
    } finally {
      rendered.unmount();
    }
  });

  test("renders the current streamed markdown without delaying whitespace or syntax", () => {
    const rendered = render(createMessageBody("Streamed"));

    try {
      rendered.rerender(createMessageBody("Streamed **markdown** text with spaces"));

      expect(rendered.container.textContent).toContain("Streamed markdown text with spaces");
      expect(rendered.container.querySelector("strong")?.textContent).toBe("markdown");
    } finally {
      rendered.unmount();
    }
  });

  test("renders the current reasoning markdown without delaying whitespace or syntax", () => {
    const rendered = render(createReasoningMessageBody("Reasoning"));

    try {
      rendered.rerender(createReasoningMessageBody("Reasoning **markdown** text with spaces"));

      expect(rendered.container.textContent).toContain("Reasoning markdown text with spaces");
      expect(rendered.container.querySelector("strong")?.textContent).toBe("markdown");
    } finally {
      rendered.unmount();
    }
  });
});
