/**
 * The citations of a transcript list: Cite on a reply or a plan opens the Cite sheet, and a
 * citation of a sent message jumps to its passage, marks it, and scrolls its first line into view.
 */
import {
  type ChatCitationSelector,
  type ChatCitationSource,
  isWorkflowArtifactSource,
} from "@openducktor/frontend-core/citations/chat-citations";
import { useRouter } from "expo-router";
import { useSessionTarget } from "@/features/session/session-target";
import { routes } from "@/navigation/routes";
import {
  type ComponentRef,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { View } from "react-native";
import { readOwnerCitations } from "@openducktor/frontend-core/citations/chat-citation-store";
import { useChatCitationStore } from "@openducktor/frontend-core/citations/use-chat-citations";
import { useFeedbackStore } from "@/app-shell/app-services";
import { CitationSheet } from "@/features/composer/citation-sheet";
import type { PresentToolCall } from "@/features/session/transcript/transcript-row-type";
import type { ShownTranscriptList } from "@/features/session/transcript/use-transcript-list-jumps";
import {
  type MarkdownMarkLayout,
  MarkdownMarkRevealContext,
} from "@/rich-content/markdown/markdown-context";
import { createCitationReveal, revealScrollOffset } from "./citation-reveal";
import { useCitationOwnerKey, usePublishTranscriptCitations } from "./session-citation-slots";
import { type CitationMark, openCitation, replyCiteRequest } from "./transcript-citations";
import { SentCommentSheet, SentFeedbackSheets } from "./sent-citations";
import {
  type SentFeedbackItem,
  type TranscriptCitations,
  TranscriptCitationsContext,
} from "./transcript-citations-context";
import { useCiteIntoChat } from "./use-cite-into-chat";
import { createValueSlot } from "./value-slot";

type ArtifactSource = Extract<ChatCitationSource, { kind: "artifact" }>;

/** The most scrolls that one reveal makes while the rows around the passage settle. */
const REVEAL_PASSES = 3;
/** FlashList holds back its offset correction for 200 ms after a programmatic scroll. */
const REVEAL_SETTLE_MS = 250;

type CitationActionsInput = {
  frameRef: RefObject<ComponentRef<typeof View> | null>;
  shown: ShownTranscriptList;
  presentToolCall: PresentToolCall;
  jumpToRow: (rowIndex: number, partKey: string | null) => Promise<void> | null;
};

/**
 * Gives the citation actions to the transcript, and shows their sheets above it: the Cite sheet,
 * the sheet of a sent feedback item, and the sheet of a pending comment on a reply. The list
 * reuses its rows, so the rows hold no sheets.
 */
export function TranscriptCitationsScope({
  children,
  ...input
}: CitationActionsInput & { children: ReactNode }): ReactElement {
  const citations = useTranscriptCitationActions(input);
  usePublishTranscriptCitations(citations.context);
  return (
    <TranscriptCitationsContext value={citations.context}>
      <MarkdownMarkRevealContext value={citations.revealMark}>{children}</MarkdownMarkRevealContext>
      {citations.sheets}
    </TranscriptCitationsContext>
  );
}

/**
 * The citation actions of the transcript: Cite on a reply or a plan opens the Cite sheet, and a
 * citation of a sent message shows its passage. The actions read the list on screen and its rows
 * when they run, so the context value stays the same while the list lives.
 */
function useTranscriptCitationActions({
  frameRef,
  shown,
  presentToolCall,
  jumpToRow,
}: CitationActionsInput) {
  const live = useRef({ shown, presentToolCall, jumpToRow });
  useLayoutEffect(() => {
    live.current = { shown, presentToolCall, jumpToRow };
  });
  // After the jump, the list on screen scrolls the start of the passage into view. The list on
  // screen reports the line of that start once it renders, which for a cut plan is after its text
  // loads. A list that stops showing drops the reveal, so a measure never moves another list.
  const [reveal] = useState(createCitationReveal<MarkdownMarkLayout | null>);
  const scrollToMark = useCallback(
    (mark: MarkdownMarkLayout, target: ShownTranscriptList["list"]) => {
      const revealPass = (pass: number): void => {
        const frame = frameRef.current;
        if (frame === null || live.current.shown.list !== target) return;
        frame.measureInWindow((_frameX, frameTop, _frameWidth, frameHeight) =>
          mark.view.measureInWindow((_x, viewTop, _width, viewHeight) => {
            const shownList = target.current;
            if (shownList === null || live.current.shown.list !== target) return;
            const offset = revealScrollOffset({
              offset: shownList.getAbsoluteLastScrollOffset(),
              inverted: live.current.shown.kind === "latest",
              frame: { top: frameTop, height: frameHeight },
              mark: { top: viewTop + mark.top, height: mark.height ?? viewHeight },
            });
            if (offset === null) return;
            shownList.scrollToOffset({ offset, animated: false });
            // Rows that come into view settle their size, and the list corrects its offset for
            // them, so the reveal checks the passage again after that.
            if (pass < REVEAL_PASSES) setTimeout(() => revealPass(pass + 1), REVEAL_SETTLE_MS);
          }),
        );
      };
      requestAnimationFrame(() => revealPass(1));
    },
    [frameRef],
  );
  const { feedback } = useFeedbackStore();
  const ownerKey = useCitationOwnerKey();
  // The new pending comment shows under its reply, so the transcript needs no notice.
  const citeIntoChat = useCiteIntoChat(ownerKey, { confirmAdded: false });
  const openCite = citeIntoChat.open;
  const router = useRouter();
  const { workspaceId } = useSessionTarget().workspace;
  // An artifact passage opens in its task document or artifact screen, which marks it. The
  // screen takes new citations for this chat while it can send.
  const showArtifact = useRef<
    ((source: ArtifactSource, selector: ChatCitationSelector) => void) | null
  >(null);
  useLayoutEffect(() => {
    showArtifact.current = (source, selector) => {
      const citation = { citeTo: ownerKey, mark: selector };
      router.push(
        isWorkflowArtifactSource(source)
          ? routes.documents(workspaceId, source.taskId, source.code, citation)
          : routes.artifact(workspaceId, source.taskId, source.code, citation),
      );
    };
  });
  const [marks] = useState(() => createValueSlot<CitationMark | null>(null));
  const [sentFeedback, setSentFeedback] = useState<SentFeedbackItem | null>(null);
  // The sheet reads the pending comment from the store, so it shows an edit at once, and it
  // closes when the comment goes away.
  const [pendingCommentId, setPendingCommentId] = useState<string | null>(null);
  const pendingComment = useChatCitationStore((state) =>
    pendingCommentId === null
      ? null
      : (readOwnerCitations(state, ownerKey).find((citation) => citation.id === pendingCommentId) ??
        null),
  );
  const showPassageUnavailable = useCallback(
    () =>
      feedback.show("info", "The original passage is not available.", {
        description: "The transcript does not have this passage now. Your message keeps the quote.",
      }),
    [feedback],
  );
  const context = useMemo<TranscriptCitations>(
    () => ({
      citeReply: (messageId) => {
        const { shown, presentToolCall } = live.current;
        const next = replyCiteRequest(shown.rows(), messageId, presentToolCall);
        if (next === null) feedback.show("error", "This reply is not in the transcript anymore.");
        else openCite(next);
      },
      openCitation: (citation) => {
        if (citation.source.kind === "artifact") {
          showArtifact.current?.(citation.source, citation.selector);
          return;
        }
        const { shown, presentToolCall, jumpToRow } = live.current;
        const opening = openCitation(shown.rows(), citation, presentToolCall);
        if (opening.kind === "unavailable") {
          showPassageUnavailable();
          return;
        }
        const cited = opening.mark;
        marks.set(cited);
        const jump = jumpToRow(
          opening.rowIndex,
          cited.kind === "parts" ? cited.startPartKey : null,
        );
        if (jump === null) {
          showPassageUnavailable();
          return;
        }
        const target = live.current.shown.list;
        reveal.start(jump, (mark) => {
          if (mark === null) showPassageUnavailable();
          else scrollToMark(mark, target);
        });
      },
      showSentFeedback: setSentFeedback,
      showPendingComment: (citation) => setPendingCommentId(citation.id),
      marks,
    }),
    [feedback, marks, openCite, reveal, scrollToMark, showPassageUnavailable],
  );
  const sheets = (
    <>
      {citeIntoChat.sheet}
      <SentFeedbackSheets
        item={sentFeedback}
        actions={context}
        onClose={() => setSentFeedback(null)}
      />
      <SentCommentSheet
        comment={sentFeedback?.kind === "comment" ? sentFeedback.comment : null}
        onClose={() => setSentFeedback(null)}
      />
      {ownerKey === null ? null : (
        <CitationSheet
          ownerKey={ownerKey}
          citation={pendingComment}
          showsQuote={false}
          onClose={() => setPendingCommentId(null)}
        />
      )}
    </>
  );
  return { context, sheets, revealMark: reveal.report };
}
