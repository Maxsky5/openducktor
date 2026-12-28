import { afterEach, describe, expect, test } from "bun:test";
import {
  type AgentChatComposerDraft,
  appendTerminalExcerptToDraft,
  createEmptyComposerDraft,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftToUserMessageParts } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import {
  AgentChatComposerEditor,
  type AgentChatComposerEditorCatalog,
} from "./agent-chat-composer-editor";
import { AGENT_CHAT_TERMINAL_EXCERPT_CHIP_BASE_CLASS_NAME } from "./agent-chat-terminal-excerpt-chip-markup";
import { UserMessageContent } from "./agent-chat-message-card-content";
import { mapUserMessageToRecallDraft } from "./agent-chat-prompt-recall";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  ComposerTerminalTargetProvider,
  useComposerTerminalTarget,
  usePublishComposerTerminalTarget,
} from "./agent-chat-terminal-target";
import { buildUserMessageContent } from "@openducktor/frontend-core/sessions/messages/agent-chat-user-message-content";

afterEach(cleanup);

const EMPTY_CATALOG: AgentChatComposerEditorCatalog = {
  supportsSlashCommands: false,
  supportsFileSearch: false,
  supportsSkillReferences: false,
  supportsSubagentReferences: false,
  slashCommands: [],
  slashCommandsError: null,
  isSlashCommandsLoading: false,
  isMcpPromptsLoading: false,
  skills: [],
  skillsError: null,
  isSkillsLoading: false,
  subagents: [],
  subagentsError: null,
  isSubagentsLoading: false,
  retrySlashCommands: () => {},
  retrySkills: () => {},
  retrySubagents: () => {},
  onCatalogMenuOpen: () => {},
  searchFiles: async () => [],
  pullRequestSource: null,
  sessionMentionScope: null,
};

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
  const editorRef = useRef<HTMLDivElement>(null);
  return (
    <QueryProvider>
      <AgentChatComposerEditor
        draft={draft}
        onDraftChange={setDraft}
        onAddFiles={() => {}}
        placeholder="Type a message"
        disabled={disabled}
        editorRef={editorRef}
        onEditorInput={() => {}}
        onSend={onSend}
        catalog={EMPTY_CATALOG}
      />
      <output data-testid="excerpt-count">
        {draft.segments.filter((segment) => segment.kind === "terminal_excerpt").length}
      </output>
    </QueryProvider>
  );
}

describe("inline terminal excerpt chips in composer and transcript", () => {
  test("renders inline chips in the composer, previews terminal logs on hover, and removes by ID", () => {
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

    fireEvent.mouseOver(chips[0]!);
    const preview = screen.getByTestId("terminal-excerpt-log-preview");
    expect(preview.textContent).toContain("FAIL src/app.test.ts");
    expect(preview.textContent).toContain("10");

    const removeButtons = screen.getAllByRole("button", {
      name: "Remove terminal excerpt from vitest (lines 10-12)",
    });
    expect(removeButtons).toHaveLength(2);

    fireEvent.click(removeButtons[0]!);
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

  test("lets Enter on the remove button activate removal instead of sending the composer message", () => {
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
    removeButton.focus();
    const notCancelled = fireEvent.keyDown(removeButton, { key: "Enter" });
    expect(notCancelled).toBe(true);
    expect(sendCount).toBe(0);
  });

  test("focuses the trailing text segment after a chip when clicking past the end of the composer", () => {
    const initialDraft = appendTerminalExcerptToDraft(
      { segments: [createTextSegment("Before", "seg-before")], attachments: [] },
      { terminalName: "Frontend", firstRow: 7, lastRow: 12, text: "VITE ready" },
      "ex-end",
    );

    render(<InlineComposerHarness initialDraft={initialDraft} />);

    const editor = screen.getByRole("combobox", { name: "Message composer" });
    const chip = screen.getByTestId("terminal-excerpt-chip");
    const trailingSegmentId = initialDraft.segments[initialDraft.segments.length - 1]?.id;
    expect(trailingSegmentId).toBeTruthy();

    // Prime remembered selection at the start segment before the chip.
    const beforeSpan = editor.querySelector<HTMLElement>('[data-text-segment-id="seg-before"]')!;
    const beforeRange = document.createRange();
    beforeRange.setStart(beforeSpan.firstChild!, 0);
    beforeRange.collapse(true);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(beforeRange);
    fireEvent.click(beforeSpan);

    const readFocusedSegmentId = (): string | undefined => {
      const anchorNode = window.getSelection()?.anchorNode;
      const anchorElement =
        anchorNode instanceof HTMLElement ? anchorNode : (anchorNode?.parentElement ?? null);
      return anchorElement?.closest<HTMLElement>("[data-text-segment-id]")?.dataset.textSegmentId;
    };

    // Click empty editor area to the right of the trailing chip (including top padding on line 1).
    const chipRect: DOMRect = {
      left: 10,
      top: 10,
      right: 180,
      bottom: 34,
      width: 170,
      height: 24,
      x: 10,
      y: 10,
      toJSON: () => ({}),
    };
    chip.getBoundingClientRect = () => chipRect;
    fireEvent.mouseDown(editor, { clientX: 240, clientY: 20 });
    fireEvent.click(editor, { clientX: 240, clientY: 20 });
    expect(readFocusedSegmentId()).toBe(trailingSegmentId);

    // Clicking the left half of the chip places the caret before it; right half places it after.
    fireEvent.mouseDown(chip, { clientX: 40, clientY: 20 });
    fireEvent.click(chip, { clientX: 40, clientY: 20 });
    expect(readFocusedSegmentId()).toBe("seg-before");

    fireEvent.mouseDown(chip, { clientX: 150, clientY: 20 });
    fireEvent.click(chip, { clientX: 150, clientY: 20 });
    expect(readFocusedSegmentId()).toBe(trailingSegmentId);

    // Top-padding click right of the chip on a single-line draft still focuses the trailing segment.
    fireEvent.mouseDown(chip, { clientX: 40, clientY: 20 });
    fireEvent.mouseDown(editor, { clientX: 240, clientY: 4 });
    fireEvent.click(editor, { clientX: 240, clientY: 4 });
    expect(readFocusedSegmentId()).toBe(trailingSegmentId);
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
    expect(AGENT_CHAT_TERMINAL_EXCERPT_CHIP_BASE_CLASS_NAME).toContain(
      "dark:bg-emerald-500/(--chip-fill)",
    );
    expect(AGENT_CHAT_TERMINAL_EXCERPT_CHIP_BASE_CLASS_NAME).toContain(
      "dark:border-emerald-800/(--chip-edge)",
    );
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

  test("preserves an active sibling target on unmount and suppresses targets when disabled", () => {
    const wrap = (children: React.ReactNode, disabled = false) => (
      <QueryProvider>
        <ComposerTerminalTargetProvider disabled={disabled}>
          {children}
        </ComposerTerminalTargetProvider>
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

    rerender(
      wrap(
        <>
          <TargetPublisher label="second" />
          <TargetReader />
        </>,
        true,
      ),
    );
    expect(screen.getByTestId("active-target").textContent).toBe("none");
  });
});
