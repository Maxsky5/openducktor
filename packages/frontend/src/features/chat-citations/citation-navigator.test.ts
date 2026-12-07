import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentChatTranscriptNavigation } from "@/components/features/agents/agent-chat/use-agent-chat-transcript-navigation";
import {
  type FakeHighlight,
  installFakeHighlights,
  markedText,
} from "@/test-utils/fake-highlights";
import {
  ARTIFACT_SCROLL_ATTRIBUTE,
  type ArtifactCitationSource,
  createArtifactCitationNavigator,
} from "./artifact-citations";
import { createTranscriptCitationNavigator } from "./chat-citation-navigator";
import { readCitationText, readRangeOffsets } from "./citation-dom";
import type { OpenCitation } from "./citation-navigator";

let highlights: Map<string, FakeHighlight>;
let restoreHighlights: () => void;
beforeEach(() => {
  ({ highlights, restore: restoreHighlights } = installFakeHighlights());
});
afterEach(() => {
  restoreHighlights();
  document.body.innerHTML = "";
});

const reply = (id: string, content: string): AgentChatMessage => ({
  id,
  role: "assistant",
  content,
  timestamp: "2026-12-01T00:00:00.000Z",
  meta: { kind: "assistant", sourceMessageId: "msg-1" },
});

const ARTIFACT: ArtifactCitationSource = {
  kind: "artifact",
  taskId: "task-1",
  artifactId: "workflow:task-1:spec",
  code: "spec",
  name: "Specification",
};

const replyCitation = (quote: string, occurrence: number): SentChatCitation => ({
  source: { kind: "reply", messageId: "msg-1", textIndex: 0 },
  selector: { quote, occurrence },
  markdown: quote,
  comment: "",
});

const artifactCitation = (quote: string): SentChatCitation => ({
  source: ARTIFACT,
  selector: { quote, occurrence: 0 },
  markdown: quote,
  comment: "",
});

/** A source root with one paragraph, in a scroll element of the Artifacts tab. */
const renderRoot = (text: string): HTMLElement => {
  const scroll = document.createElement("div");
  scroll.setAttribute(ARTIFACT_SCROLL_ATTRIBUTE, "");
  const root = document.createElement("div");
  root.innerHTML = `<p>${text}</p>`;
  scroll.append(root);
  document.body.append(scroll);
  return root;
};

const markdown = (value: string) => ({ format: "markdown" as const, value });

const transcript = (messages: AgentChatMessage[], openArtifact: OpenCitation | null = null) => {
  const jumpToMessage = mock((_id: string, onLand: (row: HTMLElement) => void) => {
    onLand(document.body);
    return true;
  });
  const navigation: AgentChatTranscriptNavigation = {
    jumpToRow: () => {},
    jumpToMessage,
    readViewportRows: () => null,
    subscribeViewportRows: () => () => {},
    scrollByWheel: () => {},
  };
  const navigator = createTranscriptCitationNavigator({
    readMessages: () => messages,
    navigation: () => navigation,
    containerRef: { current: null },
    openArtifact: () => openArtifact,
  });
  return { navigator, jumpToMessage };
};

describe("transcript navigator", () => {
  test("jumps to the source and marks the selected occurrence", () => {
    const { navigator, jumpToMessage } = transcript([reply("row-1", "Run it. Then run it.")]);
    const root = renderRoot("Run it. Then run it.");
    navigator.reportRoot("row-1", {
      element: root,
      readContent: () => markdown("Run it. Then run it."),
    });

    navigator.open(replyCitation("run it", 0), () => {});

    expect(jumpToMessage).toHaveBeenCalledWith("row-1", expect.any(Function));
    const range = highlights.get("chat-citation")?.ranges[0];
    expect(range?.toString()).toBe("run it");
    expect(readRangeOffsets(readCitationText(root), range!).start).toBe(13);
  });

  test("tells the user when the source or the occurrence is gone", () => {
    const missing = transcript([]);
    const missingUnavailable = mock(() => {});
    missing.navigator.open(replyCitation("run it", 0), missingUnavailable);
    expect(missingUnavailable).toHaveBeenCalledTimes(1);
    expect(missing.jumpToMessage).not.toHaveBeenCalled();

    const changed = transcript([reply("row-1", "Run it.")]);
    changed.navigator.reportRoot("row-1", {
      element: renderRoot("Run it."),
      readContent: () => markdown("Run it."),
    });
    const changedUnavailable = mock(() => {});
    changed.navigator.open(replyCitation("Run it", 1), changedUnavailable);
    expect(changedUnavailable).toHaveBeenCalledTimes(1);
    expect(highlights.size).toBe(0);
  });

  test("opens an artifact citation through the Artifacts tab", () => {
    const artifacts = createArtifactCitationNavigator(() => true);
    const { navigator, jumpToMessage } = transcript([], artifacts.open);
    artifacts.reportRoot(ARTIFACT.artifactId, {
      element: renderRoot("The first step. The second step."),
      readContent: () => markdown("The first step. The second step."),
    });

    navigator.open(artifactCitation("second step"), () => {});

    expect(jumpToMessage).not.toHaveBeenCalled();
    expect(markedText(highlights)).toEqual(["second step"]);
  });
});

describe("artifact navigator", () => {
  test("shows the artifact, and marks the passage once its preview reports", () => {
    const shown: ArtifactCitationSource[] = [];
    const navigator = createArtifactCitationNavigator((source) => {
      shown.push(source);
      return true;
    });
    const unavailable = mock(() => {});

    navigator.open(artifactCitation("second step"), unavailable);
    expect(shown).toEqual([ARTIFACT]);
    expect(markedText(highlights)).toEqual([]);

    navigator.reportRoot(ARTIFACT.artifactId, {
      element: renderRoot("The first step. The second step."),
      readContent: () => markdown("The first step. The second step."),
    });
    expect(markedText(highlights)).toEqual(["second step"]);
    expect(unavailable).not.toHaveBeenCalled();
  });

  test("says when the tab cannot show the artifact, or the artifact lost the passage", () => {
    const hidden = createArtifactCitationNavigator(() => false);
    const hiddenUnavailable = mock(() => {});
    hidden.open(artifactCitation("second step"), hiddenUnavailable);
    expect(hiddenUnavailable).toHaveBeenCalledTimes(1);

    const rewritten = createArtifactCitationNavigator(() => true);
    rewritten.reportRoot(ARTIFACT.artifactId, {
      element: renderRoot("A rewritten document."),
      readContent: () => markdown("A rewritten document."),
    });
    const rewrittenUnavailable = mock(() => {});
    rewritten.open(artifactCitation("second step"), rewrittenUnavailable);
    expect(rewrittenUnavailable).toHaveBeenCalledTimes(1);
    expect(markedText(highlights)).toEqual([]);
  });

  test("leaves a citation of a reply to the transcript", () => {
    const navigator = createArtifactCitationNavigator(() => true);
    const unavailable = mock(() => {});
    navigator.open(replyCitation("x", 0), unavailable);
    expect(unavailable).toHaveBeenCalledTimes(1);
  });
});

describe("one mark on the page", () => {
  test("an open removes the last mark, and a reset removes only the mark of its navigator", () => {
    const artifacts = createArtifactCitationNavigator(() => true);
    const { navigator } = transcript([reply("row-1", "Run it.")]);
    navigator.reportRoot("row-1", {
      element: renderRoot("Run it."),
      readContent: () => markdown("Run it."),
    });
    artifacts.reportRoot(ARTIFACT.artifactId, {
      element: renderRoot("The second step."),
      readContent: () => markdown("The second step."),
    });

    navigator.open(replyCitation("Run it", 0), () => {});
    artifacts.open(artifactCitation("second step"), () => {});
    expect(markedText(highlights)).toEqual(["second step"]);

    navigator.reset();
    expect(markedText(highlights)).toEqual(["second step"]);
    artifacts.reset();
    expect(markedText(highlights)).toEqual([]);
  });
});
