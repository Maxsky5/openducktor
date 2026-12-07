import {
  type ChatCitationSource,
  isWorkflowArtifactSource,
} from "@openducktor/frontend-core/citations/chat-citations";
import { createContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ShownArtifact } from "@/components/features/agents/agent-chat/agent-chat-artifact-link-context";
import { type CitationNavigator, createCitationNavigator } from "./citation-navigator";

export type ArtifactCitationSource = Extract<ChatCitationSource, { kind: "artifact" }>;

/** The attribute of the element that scrolls an artifact preview. */
export const ARTIFACT_SCROLL_ATTRIBUTE = "data-artifact-scroll";

/** Shows the artifact of a source in the Artifacts tab. False when the tab cannot show it. */
export type ShowArtifact = (source: ArtifactCitationSource) => boolean;

/**
 * The navigator of the Artifacts tab next to a task chat: it shows the cited artifact. The
 * artifact previews report their source roots to it.
 */
export const createArtifactCitationNavigator = (showArtifact: ShowArtifact): CitationNavigator =>
  createCitationNavigator({
    show: (source, onShown) => {
      if (source.kind !== "artifact" || !showArtifact(source)) return null;
      onShown();
      return source.artifactId;
    },
    scrollContainer: (root) => root.closest<HTMLElement>(`[${ARTIFACT_SCROLL_ATTRIBUTE}]`),
  });

/** The artifact citations of a task chat: its owner key and the navigator of its Artifacts tab. */
export type ArtifactCitations = {
  /** The citation owner key of the chat, or null while it cannot take citations. */
  ownerKey: string | null;
  navigator: CitationNavigator;
};

export const ArtifactCitationsContext = createContext<ArtifactCitations | null>(null);

/** One navigator for the life of the page. It shows an artifact with the latest `showArtifact`. */
const useArtifactCitationNavigator = (showArtifact: ShowArtifact): CitationNavigator => {
  const latest = useRef(showArtifact);
  useLayoutEffect(() => {
    latest.current = showArtifact;
  });
  const [navigator] = useState(() =>
    createArtifactCitationNavigator((source) => latest.current(source)),
  );
  return navigator;
};

/**
 * The artifact citations of the task chat of a page, or null for a chat without a task. The
 * Artifacts tab shows a cited artifact through `artifactLinks`.
 */
export const useTaskChatArtifactCitations = (
  artifactLinks: { taskId: string; showArtifact: (artifact: ShownArtifact) => void } | null,
  ownerKey: string | null,
): ArtifactCitations | null => {
  const navigator = useArtifactCitationNavigator((source) => {
    if (!artifactLinks || source.taskId !== artifactLinks.taskId) return false;
    artifactLinks.showArtifact(
      isWorkflowArtifactSource(source)
        ? { kind: "workflow", code: source.code }
        : { kind: "artifact", artifactId: source.artifactId },
    );
    return true;
  });
  const hasArtifacts = artifactLinks !== null;
  return useMemo(
    () => (hasArtifacts ? { ownerKey, navigator } : null),
    [hasArtifacts, navigator, ownerKey],
  );
};
