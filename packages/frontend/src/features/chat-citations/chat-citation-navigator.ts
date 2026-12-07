import {
  type ChatCitationSource,
  findCitationSourceMessage,
  readCitationSources,
} from "@openducktor/frontend-core/citations/chat-citations";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  createContext,
  type RefObject,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AgentChatTranscriptNavigation } from "@/components/features/agents/agent-chat/use-agent-chat-transcript-navigation";
import {
  type CitationNavigator,
  type CitationReveal,
  createCitationNavigator,
  type OpenCitation,
} from "./citation-navigator";

export const ChatCitationNavigatorContext = createContext<CitationNavigator | null>(null);

/**
 * The navigator of the visible transcript for the parts of the chat outside it, such as the
 * message queue in the composer. Each transcript shows it while the transcript is visible.
 */
export type ChatCitationNavigatorSlot = {
  show: (navigator: CitationNavigator) => void;
  hide: (navigator: CitationNavigator) => void;
};

export const ChatCitationNavigatorSlotContext = createContext<ChatCitationNavigatorSlot | null>(
  null,
);

/** The navigator slot of a chat surface, and the navigator that it shows now. */
type ChatCitationNavigatorSlotState = {
  slot: ChatCitationNavigatorSlot;
  navigator: CitationNavigator | null;
};

export const useChatCitationNavigatorSlot = (): ChatCitationNavigatorSlotState => {
  const [navigator, setNavigator] = useState<CitationNavigator | null>(null);
  const [slot] = useState<ChatCitationNavigatorSlot>(() => ({
    show: (next) => setNavigator(next),
    // A hidden transcript clears the slot only while it still holds its own navigator.
    hide: (previous) => setNavigator((current) => (current === previous ? null : current)),
  }));
  return { slot, navigator };
};

/** Shows the navigator of a transcript in the slot of its chat surface while it is visible. */
const useShowNavigatorInSlot = (navigator: CitationNavigator): void => {
  const slot = use(ChatCitationNavigatorSlotContext);
  useEffect(() => {
    if (!slot) return;
    slot.show(navigator);
    return () => slot.hide(navigator);
  }, [navigator, slot]);
};

/**
 * The navigator of a transcript: it jumps to the row of a cited reply. It opens an artifact
 * citation through `openArtifact`.
 */
export const createTranscriptCitationNavigator = ({
  readMessages,
  navigation,
  containerRef,
  openArtifact,
}: TranscriptCitationInput): CitationNavigator => {
  const reveal: CitationReveal = {
    show: (source, onShown) => {
      const message = findCitationSourceMessage(readMessages(), source);
      if (!message) return null;
      return navigation().jumpToMessage(message.id, onShown) ? message.id : null;
    },
    scrollContainer: () => containerRef.current,
  };
  return createCitationNavigator(reveal, openArtifact);
};

type TranscriptCitationInput = {
  readMessages: () => readonly AgentChatMessage[];
  navigation: () => AgentChatTranscriptNavigation;
  containerRef: RefObject<HTMLElement | null>;
  /**
   * Opens a citation that the transcript cannot show, such as a citation of a task artifact. Null
   * where the chat shows no artifacts.
   */
  openArtifact: () => OpenCitation | null;
};

/** The citation jumps of a transcript, and the citation source of each of its rows. */
export type TranscriptCitations = {
  navigator: CitationNavigator;
  /** The citation source of a row, by its message ID, or null for a row that is no reply. */
  sourceOf: (key: string) => ChatCitationSource | null;
};

/**
 * The citations of a transcript, with one navigator for the life of the transcript. They read the
 * latest input. A session change resets the navigator.
 */
export const useTranscriptCitations = (
  input: {
    messages: readonly AgentChatMessage[];
    navigation: AgentChatTranscriptNavigation;
    containerRef: RefObject<HTMLElement | null>;
    /** Opens a citation that the transcript cannot show, or null where the chat has no artifacts. */
    openArtifact: OpenCitation | null;
  },
  sessionKey: string,
): TranscriptCitations => {
  const latest = useRef(input);
  useLayoutEffect(() => {
    latest.current = input;
  });
  const [citations] = useState((): TranscriptCitations => {
    const readMessages = () => latest.current.messages;
    // The sources of the last message list. A new list makes them again on the next read.
    let sources: {
      messages: readonly AgentChatMessage[];
      byKey: ReadonlyMap<string, ChatCitationSource>;
    } | null = null;
    return {
      navigator: createTranscriptCitationNavigator({
        readMessages,
        navigation: () => latest.current.navigation,
        containerRef: input.containerRef,
        openArtifact: () => latest.current.openArtifact,
      }),
      sourceOf: (key) => {
        const messages = readMessages();
        if (sources?.messages !== messages) {
          sources = { messages, byKey: readCitationSources(messages) };
        }
        return sources.byKey.get(key) ?? null;
      },
    };
  });
  const { navigator } = citations;
  useEffect(() => {
    void sessionKey;
    return () => navigator.reset();
  }, [navigator, sessionKey]);
  useShowNavigatorInSlot(navigator);
  return citations;
};
