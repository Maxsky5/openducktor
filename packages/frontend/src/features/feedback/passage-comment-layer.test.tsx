import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { act, cleanup, render, screen } from "@testing-library/react";
import { toChatCitationOwnerKey } from "@openducktor/frontend-core/citations/chat-citation-store";
import type { ChatCitationSource } from "@openducktor/frontend-core/citations/chat-citations";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  type CitationNavigator,
  createCitationNavigator,
} from "@/features/chat-citations/citation-navigator";
import { CitationSourceRoot } from "@/features/chat-citations/citation-source-root";
import { CitationSurface } from "@/features/chat-citations/citation-surface";
import { installFakeHighlights } from "@/test-utils/fake-highlights";

const OWNER = toChatCitationOwnerKey({ workspaceId: "w", workspaceSessionId: "s" })!;
const SOURCE: ChatCitationSource = { kind: "reply", messageId: "msg-1", textIndex: 0 };
const SELECTOR = { quote: "second step", occurrence: 0 };

// happy-dom has no layout. The fake gives each range one line box.
/** A list of one line box, as a browser gives for a range on one line. */
const lineBoxes = (rect: DOMRect): DOMRectList => ({
  0: rect,
  length: 1,
  item: (index: number) => (index === 0 ? rect : null),
  [Symbol.iterator]: () => [rect][Symbol.iterator](),
});

let connection: ClientConnection;
let restoreHighlights: () => void;
beforeEach(() => {
  connection = createTestClientConnection({ scheduleTask: () => () => {} });
  restoreHighlights = installFakeHighlights().restore;
  spyOn(Range.prototype, "getClientRects").mockImplementation(() =>
    lineBoxes(new DOMRect(20, 10, 80, 18)),
  );
});
afterEach(async () => {
  // The layer clears its marks when it unmounts, so it unmounts before the fakes go.
  cleanup();
  restoreHighlights();
  await connection.dispose();
});

/** A navigator whose surface shows the root of each source at once. */
const createNavigator = (): CitationNavigator =>
  createCitationNavigator({
    show: (_source, onShown) => {
      onShown();
      return "row-1";
    },
    scrollContainer: () => null,
  });

const CONTAINER = { current: null };
const sourceOf = (key: string): ChatCitationSource | null => (key === "row-1" ? SOURCE : null);

const surface = (navigator: CitationNavigator, text: string) => (
  <ClientConnectionProvider connection={connection}>
    <CitationSurface
      registry={navigator}
      ownerKey={OWNER}
      containerRef={CONTAINER}
      sourceOf={sourceOf}
    >
      <CitationSourceRoot sourceKey="row-1" content={{ format: "markdown", value: text }} citable>
        <p>{text}</p>
      </CitationSourceRoot>
    </CitationSurface>
  </ClientConnectionProvider>
);

const renderSurface = (navigator: CitationNavigator, text = "The first step. The second step.") =>
  render(surface(navigator, text));

const addPendingComment = (): void => {
  act(() => {
    connection.drafts.citations.getState().addCitation(OWNER, {
      source: SOURCE,
      selector: SELECTOR,
      markdown: "second step",
      comment: "Why a second step?",
    });
  });
};

describe("PassageCommentLayer", () => {
  test("opens the pin of a pending comment, with its actions, when the user shows its source", async () => {
    const navigator = createNavigator();
    addPendingComment();
    renderSurface(navigator);
    expect(screen.getAllByTestId("passage-comment-pin")).toHaveLength(1);

    const citation = { source: SOURCE, selector: SELECTOR, markdown: "second step", comment: "" };
    act(() => navigator.open(citation, () => {}));

    // One pin, the pending one, opens in the same update with the actions of a pending comment.
    expect(screen.getAllByTestId("passage-comment-pin")).toHaveLength(1);
    const card = screen.getByTestId("comment-card");
    expect(card.textContent).toContain("Why a second step?");
    expect(card.textContent).toContain("Pending");
    expect(screen.getByRole("button", { name: "Edit" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Remove" })).toBeDefined();
    // The popover places itself after the update.
    await act(async () => {});
    act(() => navigator.reset());
  });

  test("keeps the reported roots while the text of a root changes", () => {
    const navigator = createNavigator();
    const view = renderSurface(navigator, "The first");
    const roots = navigator.listRoots();
    view.rerender(surface(navigator, "The first step."));
    expect(navigator.listRoots()).toBe(roots);
    expect(navigator.readRoot("row-1")?.readContent().value).toBe("The first step.");
  });

  test("finds the passage of a pin again when the text of its root changes", () => {
    const navigator = createNavigator();
    addPendingComment();
    const view = renderSurface(navigator, "The first step. The second step.");
    expect(screen.getAllByTestId("passage-comment-pin")).toHaveLength(1);

    view.rerender(surface(navigator, "A new text."));
    expect(screen.queryAllByTestId("passage-comment-pin")).toHaveLength(0);

    view.rerender(surface(navigator, "A new text. Then the second step."));
    expect(screen.getAllByTestId("passage-comment-pin")).toHaveLength(1);
  });
});
