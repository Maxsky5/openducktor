import {
  SessionViewVisibilityBusContext,
  type SessionViewVisibilityBus,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type ReactNode, useRef, useState } from "react";
import { toChatCitationOwnerKey } from "@openducktor/frontend-core/citations/chat-citation-store";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { CitationSourceRoot } from "./citation-source-root";
import { PendingFeedbackRow } from "@/features/feedback/pending-feedback-row";
import { type FakeHighlight, installFakeHighlights } from "@/test-utils/fake-highlights";
import { createCitationSourceRegistry } from "./citation-source-registry";
import { CitationSurface } from "./citation-surface";
import { readCitationSource } from "@openducktor/frontend-core/citations/chat-citations";

const OWNER = toChatCitationOwnerKey({ workspaceId: "w", workspaceSessionId: "s" })!;
const MESSAGES: AgentChatMessage[] = [
  {
    id: "row-1",
    role: "assistant",
    content: "Run it. Then run it.",
    timestamp: "2026-12-01T00:00:00.000Z",
    meta: { kind: "assistant", sourceMessageId: "msg-1" },
  },
];

let connection: ClientConnection;
beforeEach(() => {
  connection = createTestClientConnection({ scheduleTask: () => () => {} });
});
afterEach(async () => {
  document.getSelection()?.removeAllRanges();
  await connection.dispose();
});

let highlights: Map<string, FakeHighlight>;
let restoreHighlights: () => void;
beforeEach(() => {
  ({ highlights, restore: restoreHighlights } = installFakeHighlights());
});
afterEach(() => {
  cleanup();
  restoreHighlights();
});

const Harness = ({ citable, children }: { citable: boolean; children?: ReactNode }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [registry] = useState(() => createCitationSourceRegistry());
  return (
    <ClientConnectionProvider connection={connection}>
      <CitationSurface
        registry={registry}
        ownerKey={OWNER}
        containerRef={containerRef}
        sourceOf={(key) => {
          const message = MESSAGES.find((candidate) => candidate.id === key);
          return message ? readCitationSource(MESSAGES, message) : null;
        }}
      >
        <div ref={containerRef}>
          <CitationSourceRoot
            sourceKey="row-1"
            content={{ format: "markdown", value: "Run it. Then *run it*." }}
            citable={citable}
          >
            <p>Run it. Then run it.</p>
          </CitationSourceRoot>
        </div>
      </CitationSurface>
      <PendingFeedbackRow citationOwnerKey={OWNER} commentOwnerKey={null} />
      {children}
    </ClientConnectionProvider>
  );
};

/** Selects the text, and waits for the frame in which the Cite button reads the selection. */
const select = async (text: Text, start: number, end: number): Promise<void> => {
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, end);
  await act(async () => {
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
};

const paragraphText = (): Text => {
  // SAFETY: The harness paragraph holds one text node.
  return screen.getByText("Run it. Then run it.").firstChild as Text;
};

describe("cite a selection", () => {
  test("adds the selected occurrence with the comment that the user writes", async () => {
    render(<Harness citable />);
    await select(paragraphText(), 13, 19);
    fireEvent.click(screen.getByTestId("chat-citation-cite-button"));

    // The box marks the passage while the user writes, since the field takes the selection.
    expect(highlights.get("chat-citation-draft")?.ranges.map(String)).toEqual(["run it"]);
    fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), {
      target: { value: "Why twice?" },
    });
    fireEvent.click(screen.getByTestId("comment-card-save"));

    const [citation] = connection.drafts.citations.getState().getPendingCitations(OWNER);
    expect(citation).toMatchObject({
      source: { kind: "reply", messageId: "msg-1", textIndex: 0 },
      selector: { quote: "run it", occurrence: 0 },
      markdown: "*run it*",
      comment: "Why twice?",
    });
    expect(screen.queryByTestId("chat-citation-comment-box")).toBeNull();
    expect(highlights.has("chat-citation-draft")).toBe(false);

    // The composer shows the comment as a chip, which removes it.
    const chip = screen.getByTestId("feedback-chip");
    expect(chip.textContent).toContain("Agent message");
    expect(chip.textContent).toContain("Why twice?");
    fireEvent.click(screen.getByRole("button", { name: /Remove the comment on agent message/ }));
    expect(connection.drafts.citations.getState().getPendingCitations(OWNER)).toEqual([]);
  });

  test("Escape closes the comment box without a comment", async () => {
    render(<Harness citable />);
    await select(paragraphText(), 0, 6);
    fireEvent.click(screen.getByTestId("chat-citation-cite-button"));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Comment" }), {
      key: "Escape",
    });
    expect(screen.queryByTestId("chat-citation-comment-box")).toBeNull();
    expect(connection.drafts.citations.getState().getPendingCitations(OWNER)).toEqual([]);
  });

  test("offers no Cite action for whitespace or a source that is not citable", async () => {
    const view = render(<Harness citable />);
    await select(paragraphText(), 7, 8);
    expect(screen.queryByTestId("chat-citation-cite-button")).toBeNull();
    view.unmount();

    render(<Harness citable={false} />);
    await select(paragraphText(), 0, 6);
    expect(screen.queryByTestId("chat-citation-cite-button")).toBeNull();
    expect(connection.drafts.citations.getState().getPendingCitations(OWNER)).toEqual([]);
  });

  test("hides an open comment box while the session view hides and restores unsaved text on show", async () => {
    let shown = true;
    const hideListeners = new Set<() => void>();
    const showListeners = new Set<() => void>();
    const bus: SessionViewVisibilityBus = {
      isShown: () => shown,
      hideVersion: () => (shown ? 0 : 1),
      subscribeHide: (listener) => {
        hideListeners.add(listener);
        return () => hideListeners.delete(listener);
      },
      subscribeShow: (listener) => {
        showListeners.add(listener);
        return () => showListeners.delete(listener);
      },
    };
    render(
      <SessionViewVisibilityBusContext value={bus}>
        <Harness citable />
      </SessionViewVisibilityBusContext>,
    );
    await select(paragraphText(), 0, 6);
    fireEvent.click(screen.getByTestId("chat-citation-cite-button"));
    expect(screen.getByTestId("chat-citation-comment-box")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), {
      target: { value: "Keep this unsaved draft" },
    });

    act(() => {
      shown = false;
      for (const listener of hideListeners) listener();
    });
    expect(screen.queryByTestId("chat-citation-comment-box")).toBeNull();
    expect(screen.queryByTestId("chat-citation-cite-button")).toBeNull();
    expect(highlights.has("chat-citation-draft")).toBe(false);

    act(() => {
      shown = true;
      for (const listener of showListeners) listener();
    });
    expect(screen.getByTestId("chat-citation-comment-box")).toBeTruthy();
    expect(highlights.get("chat-citation-draft")?.ranges.map(String)).toEqual(["Run it"]);
    const restoredBox = screen.getByRole("textbox", { name: "Comment" });
    if (!(restoredBox instanceof HTMLTextAreaElement)) {
      throw new Error("Expected comment textarea.");
    }
    expect(restoredBox.value).toBe("Keep this unsaved draft");

    fireEvent.click(screen.getByTestId("comment-card-save"));
    const [citation] = connection.drafts.citations.getState().getPendingCitations(OWNER);
    expect(citation?.comment).toBe("Keep this unsaved draft");
  });
});
