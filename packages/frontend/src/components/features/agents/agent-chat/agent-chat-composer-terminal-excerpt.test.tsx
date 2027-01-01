import { afterEach, describe, expect, test } from "bun:test";
import {
  type AgentChatComposerDraft,
  createEmptyComposerDraft,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftToUserMessageParts } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { buildComposerCatalog } from "./agent-chat-composer-test-helpers";
import { ComposerEditor } from "./composer-editor/composer-editor";
import { UserMessageContent } from "./agent-chat-message-card-content";
import { mapUserMessageToRecallDraft } from "./agent-chat-prompt-recall";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  ComposerTerminalTargetProvider,
  useComposerTerminalTarget,
  usePublishComposerTerminalTarget,
} from "./agent-chat-terminal-target";
import { buildUserMessageContent } from "@openducktor/frontend-core/sessions/messages/agent-chat-user-message-content";
import { appendTerminalExcerptToDraft } from "@openducktor/frontend-core/test-support/terminal-excerpt-draft";

afterEach(cleanup);

function InlineComposerHarness({
  initialDraft,
  disabled = false,
  onSend = () => {},
}: {
  initialDraft: AgentChatComposerDraft;
  disabled?: boolean;
  onSend?: () => void;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [catalog] = useState(buildComposerCatalog);
  return (
    <QueryProvider>
      <ComposerEditor
        draftKey="draft-1"
        draft={draft}
        onDraftChange={setDraft}
        onAddFiles={() => {}}
        placeholder="Type a message"
        disabled={disabled}
        onSubmit={onSend}
        catalog={catalog}
      />
      <output data-testid="excerpt-count">
        {draft.segments.filter((segment) => segment.kind === "terminal_excerpt").length}
      </output>
    </QueryProvider>
  );
}

describe("inline terminal excerpt chips in composer and transcript", () => {
  test("renders inline chips in the composer, previews terminal logs on focus, and removes by ID", async () => {
    const first = appendTerminalExcerptToDraft(
      { segments: [createTextSegment("Compare")], attachments: [] },
      {
        terminalName: "vitest",
        firstRow: 10,
        lastRow: 12,
        text: "  FAIL src/app.test.ts\n  Error: expected true\n",
      },
      "ex-1",
    );
    const initialDraft = appendTerminalExcerptToDraft(
      first,
      {
        terminalName: "vitest",
        firstRow: 10,
        lastRow: 12,
        text: "  FAIL src/app.test.ts\n  Error: expected true\n",
      },
      "ex-2",
    );

    render(<InlineComposerHarness initialDraft={initialDraft} />);

    const chips = screen.getAllByTestId("terminal-excerpt-chip");
    expect(chips).toHaveLength(2);
    expect(screen.getByTestId("excerpt-count").textContent).toBe("2");

    const removeButtons = screen.getAllByRole("button", {
      name: "Remove terminal excerpt from vitest (lines 10-12)",
    });
    expect(removeButtons).toHaveLength(2);

    await act(async () => removeButtons[0]?.focus());
    // The tooltip repeats its content for screen readers.
    const [preview] = screen.getAllByTestId("terminal-excerpt-log-preview");
    expect(preview?.textContent).toContain("FAIL src/app.test.ts");
    expect(preview?.textContent).toContain("10");

    await act(async () => void fireEvent.click(removeButtons[0]!));
    expect(screen.getByTestId("excerpt-count").textContent).toBe("1");
    expect(screen.getAllByTestId("terminal-excerpt-chip")).toHaveLength(1);
    expect(screen.queryByTestId("terminal-excerpt-log-preview")).toBeNull();
  });

  test("ignores chip removal clicks when the composer is disabled", () => {
    const initialDraft = appendTerminalExcerptToDraft(
      createEmptyComposerDraft(),
      { terminalName: "Shell", firstRow: 1, lastRow: 1, text: "   " },
      "ex-space",
    );

    render(<InlineComposerHarness initialDraft={initialDraft} disabled />);

    const removeButton = screen.getByRole("button", {
      name: "Remove terminal excerpt from Shell (line 1)",
    });
    fireEvent.click(removeButton);
    expect(screen.getByTestId("excerpt-count").textContent).toBe("1");
  });

  test("lets Enter on the remove button activate removal instead of sending the composer message", async () => {
    let sendCount = 0;
    const initialDraft = appendTerminalExcerptToDraft(
      { segments: [createTextSegment("Unfinished")], attachments: [] },
      { terminalName: "Shell", firstRow: 1, lastRow: 1, text: "err" },
      "ex-kb",
    );

    render(
      <InlineComposerHarness
        initialDraft={initialDraft}
        onSend={() => {
          sendCount += 1;
        }}
      />,
    );

    const removeButton = screen.getByRole("button", {
      name: "Remove terminal excerpt from Shell (line 1)",
    });
    await act(async () => removeButton.focus());
    const notCancelled = fireEvent.keyDown(removeButton, { key: "Enter" });
    expect(notCancelled).toBe(true);
    expect(sendCount).toBe(0);
  });

  test("renders sent terminal excerpts inline inside user messages and restores them on prompt recall", () => {
    const draft = appendTerminalExcerptToDraft(
      { segments: [createTextSegment("Why did")], attachments: [] },
      {
        terminalName: "vitest",
        firstRow: 12,
        lastRow: 13,
        text: "FAIL src/app.test.ts\n  Error: boom\n",
      },
      "ex-1",
    );
    const withTail: AgentChatComposerDraft = {
      ...draft,
      segments: draft.segments.map((segment, index) =>
        index === draft.segments.length - 1 && segment.kind === "text"
          ? { ...segment, text: " fail?" }
          : segment,
      ),
    };
    const parts = draftToUserMessageParts(withTail);
    const displayParts = parts.filter((part) => part.kind !== "slash_command");
    const fullText = parts.map((part) => (part.kind === "text" ? part.text : "")).join("");
    const message: AgentChatMessage = {
      id: "msg-1",
      role: "user",
      content: fullText,
      timestamp: "2026-12-05T21:00:00.000Z",
      meta: { kind: "user", state: "read", parts: displayParts },
    };

    const display = buildUserMessageContent(message);
    expect(display.nodes).toMatchObject([
      { kind: "text", text: "Why did " },
      {
        kind: "terminal_excerpt",
        excerpt: {
          terminalName: "vitest",
          firstRow: 12,
          lastRow: 13,
          text: "FAIL src/app.test.ts\n  Error: boom\n",
        },
      },
      { kind: "text", text: " fail?" },
    ]);

    const recalled = mapUserMessageToRecallDraft(message);
    expect(
      recalled?.segments.filter((segment) => segment.kind === "terminal_excerpt"),
    ).toHaveLength(1);
    expect(recalled?.segments.find((segment) => segment.kind === "terminal_excerpt")).toMatchObject(
      {
        kind: "terminal_excerpt",
        excerpt: {
          terminalName: "vitest",
          firstRow: 12,
          lastRow: 13,
          text: "FAIL src/app.test.ts\n  Error: boom\n",
        },
      },
    );

    render(<UserMessageContent message={message} />);
    expect(screen.getByText(/Why did/)).toBeTruthy();
    expect(screen.getByText(/fail\?/)).toBeTruthy();
    expect(screen.getByTestId("terminal-excerpt-chip").textContent).toContain("vitest");
    expect(screen.getByTestId("terminal-excerpt-chip").textContent).toContain("lines 12-13");
    expect(screen.queryByRole("button", { name: /Remove terminal excerpt/ })).toBeNull();
  });
});

describe("ComposerTerminalTargetProvider", () => {
  function TargetPublisher({ label }: { label: string }) {
    usePublishComposerTerminalTarget({
      bindingKey: `binding-${label}`,
      appendExcerpt: () => true,
    });
    return null;
  }

  function TargetReader() {
    const target = useComposerTerminalTarget();
    return <output data-testid="active-target">{target?.bindingKey ?? "none"}</output>;
  }

  test("preserves an active sibling target on unmount", () => {
    const wrap = (children: React.ReactNode) => (
      <QueryProvider>
        <ComposerTerminalTargetProvider>{children}</ComposerTerminalTargetProvider>
      </QueryProvider>
    );

    const { rerender } = render(
      wrap(
        <>
          <TargetPublisher label="first" />
          <TargetReader />
        </>,
      ),
    );
    expect(screen.getByTestId("active-target").textContent).toBe("binding-first");

    rerender(
      wrap(
        <>
          <TargetPublisher label="first" />
          <TargetPublisher label="second" />
          <TargetReader />
        </>,
      ),
    );
    expect(screen.getByTestId("active-target").textContent).toBe("binding-second");

    rerender(
      wrap(
        <>
          <TargetPublisher label="second" />
          <TargetReader />
        </>,
      ),
    );
    expect(screen.getByTestId("active-target").textContent).toBe("binding-second");
  });
});
