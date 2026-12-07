import type { ChatCitation } from "@openducktor/frontend-core/citations/chat-citation-store";
import { readOwnerCitations } from "@openducktor/frontend-core/citations/chat-citation-store";
import {
  type ChatCitationSource,
  isSameCitationSource,
} from "@openducktor/frontend-core/citations/chat-citations";
import { useChatCitationStore } from "@openducktor/frontend-core/citations/use-chat-citations";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { MessageSquareText } from "lucide-react";
import {
  memo,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { type CitationText, readCitationText } from "@/features/chat-citations/citation-dom";
import {
  findCitedRangeInText,
  type OpenedCitation,
  openedCitationStore,
  showOpenedCitation,
  showPendingPassages,
} from "@/features/chat-citations/citation-highlights";
import type { CitationSourceRegistry } from "@/features/chat-citations/citation-source-registry";
import { cn } from "@/lib/utils";
import { FeedbackItemCard } from "./feedback-item";
import { AT_SOURCE, pendingPassageItem, sentPassageItem } from "./passage-feedback";

const PIN_SIZE_PX = 18;
/** A pin sits in the gutter before the first line of its passage, clear of the text. */
const PIN_GUTTER_PX = PIN_SIZE_PX + 6;

type PinPlace = { top: number; left: number };

/**
 * A passage with a comment: its root and its range. Only a change of the text or of its nodes moves
 * the range. `ends` holds the nodes at the start and the end of the range when the scan found it.
 */
type PinTarget = { key: string; element: HTMLElement; range: Range; ends: [Node, Node] } & (
  | { kind: "pending"; citation: ChatCitation }
  | { kind: "opened"; opened: OpenedCitation }
);

type PlacedPin = PinTarget & { place: PinPlace };

/** The passages with a comment, and the keys of the roots whose sources have a comment. */
type PinScan = { targets: readonly PinTarget[]; commentedRoots: ReadonlySet<string> };

const NO_SCAN: PinScan = { targets: [], commentedRoots: new Set() };
const NO_PINS: readonly PlacedPin[] = [];

/** The left edge of the nearest ancestor that clips its content, or null without one. */
const clipLeft = (element: HTMLElement): number | null => {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowX } = getComputedStyle(node);
    if (overflowX !== "visible") return node.getBoundingClientRect().left;
  }
  return null;
};

/** The box of a root, and the left edge of a pin in it. Each root reads them once per pass. */
type RootPlace = { rect: DOMRect; pinLeft: number };

const readRootPlace = (element: HTMLElement): RootPlace => {
  const rect = element.getBoundingClientRect();
  const clip = clipLeft(element);
  // A narrow gutter moves the pin inside the clip edge, so the pin always shows whole.
  const pinLeft = clip === null ? -PIN_GUTTER_PX : Math.max(-PIN_GUTTER_PX, clip - rect.left + 2);
  return { rect, pinLeft };
};

/** The place of each pin in its root: in the gutter, on the first line of its passage. */
const placePins = (targets: readonly PinTarget[]): readonly PlacedPin[] => {
  const roots = new Map<HTMLElement, RootPlace>();
  const pins: PlacedPin[] = [];
  for (const target of targets) {
    const first = [...target.range.getClientRects()].find((rect) => rect.width > 0);
    if (!first) continue;
    let root = roots.get(target.element);
    if (!root) {
      root = readRootPlace(target.element);
      roots.set(target.element, root);
    }
    const top = first.top - root.rect.top + (first.height - PIN_SIZE_PX) / 2;
    pins.push({ ...target, place: { top, left: root.pinLeft } });
  }
  return pins.length === 0 ? NO_PINS : pins;
};

/** The pending comment that an opened citation is, or null for a sent one. */
const pendingOf = (
  citations: readonly ChatCitation[],
  opened: OpenedCitation,
): ChatCitation | null =>
  citations.find(
    (citation) =>
      isSameCitationSource(citation.source, opened.citation.source) &&
      citation.selector.quote === opened.citation.selector.quote &&
      citation.selector.occurrence === opened.citation.selector.occurrence,
  ) ?? null;

/** The key of the pin that shows an opened citation: its pending comment, or the sent one. */
const openedPinKey = (citations: readonly ChatCitation[], opened: OpenedCitation): string =>
  pendingOf(citations, opened)?.id ?? "opened";

/**
 * The passages with a comment in the roots of one surface. Each root reads its citation text once.
 * Without a comment, it reads no root.
 */
const scanPins = ({
  roots,
  citations,
  opened,
  registry,
  sourceOf,
}: {
  roots: ReadonlyMap<string, { element: HTMLElement }>;
  citations: readonly ChatCitation[];
  opened: OpenedCitation | null;
  registry: CitationSourceRegistry;
  sourceOf: (key: string) => ChatCitationSource | null;
}): PinScan => {
  const texts = new Map<HTMLElement, CitationText>();
  const textOf = (element: HTMLElement): CitationText => {
    let text = texts.get(element);
    if (!text) {
      text = readCitationText(element);
      texts.set(element, text);
    }
    return text;
  };
  const targets: PinTarget[] = [];
  const commentedRoots = new Set<string>();
  if (citations.length > 0) {
    for (const [key, { element }] of roots) {
      const source = sourceOf(key);
      if (source === null) continue;
      for (const citation of citations) {
        if (!isSameCitationSource(citation.source, source)) continue;
        commentedRoots.add(key);
        const range = findCitedRangeInText(textOf(element), citation.selector);
        if (range) {
          const ends: [Node, Node] = [range.startContainer, range.endContainer];
          targets.push({ kind: "pending", key: citation.id, element, range, ends, citation });
        }
      }
    }
  }
  // A pending comment that the user opens shows at its own pin, with its actions.
  const openedRoot = opened?.registry === registry ? roots.get(opened.sourceKey) : undefined;
  if (opened && openedRoot && pendingOf(citations, opened) === null) {
    commentedRoots.add(opened.sourceKey);
    const { element } = openedRoot;
    const range = findCitedRangeInText(textOf(element), opened.citation.selector);
    if (range) {
      const ends: [Node, Node] = [range.startContainer, range.endContainer];
      targets.push({ kind: "opened", key: "opened", element, range, ends, opened });
    }
  }
  return commentedRoots.size === 0 ? NO_SCAN : { targets, commentedRoots };
};

/** The text position under a point, or null outside text. */
const caretAt = (x: number, y: number): { node: Node; offset: number } | null => {
  const position = document.caretPositionFromPoint?.(x, y);
  if (position) return { node: position.offsetNode, offset: position.offset };
  const range = document.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
};

/**
 * The comments on the passages of one surface, such as a transcript or the Artifacts tab. Each
 * passage with a pending comment keeps a soft mark and a pin at its end. A sent comment that the
 * user opened shows at a pin too, with its details open. A click on a pin opens the comment.
 */
export const PassageCommentLayer = memo(function PassageCommentLayer(
  props: PassageCommentLayerProps,
): ReactElement {
  // A chat that cannot send has no pending comments, and may have no host connection.
  return props.ownerKey === null ? (
    <PassageCommentPins {...props} citations={NO_CITATIONS} />
  ) : (
    <PendingPassageComments {...props} ownerKey={props.ownerKey} />
  );
});

type PassageCommentLayerProps = {
  /** The chat whose pending comments the layer shows, or null when it cannot take any. */
  ownerKey: string | null;
  registry: CitationSourceRegistry;
  /** The citation source of a root, by its source key, or null when it is gone. */
  sourceOf: (key: string) => ChatCitationSource | null;
};

const NO_CITATIONS: ChatCitation[] = [];

function PendingPassageComments(
  props: PassageCommentLayerProps & { ownerKey: string },
): ReactElement {
  const citations = useChatCitationStore((state) => readOwnerCitations(state, props.ownerKey));
  return <PassageCommentPins {...props} citations={citations} />;
}

function PassageCommentPins({
  ownerKey,
  registry,
  sourceOf,
  citations,
}: PassageCommentLayerProps & { citations: readonly ChatCitation[] }): ReactElement {
  const layer = useId();
  const roots = useSyncExternalStore(
    registry.subscribeRoots,
    registry.listRoots,
    registry.listRoots,
  );
  const opened = useSyncExternalStore(
    openedCitationStore.subscribe,
    openedCitationStore.read,
    openedCitationStore.read,
  );
  const [{ targets, commentedRoots }, setScan] = useState(NO_SCAN);
  const [pins, setPins] = useState(NO_PINS);
  // A root changes size when its text wraps again, so its pins move with it.
  const [layoutVersion, setLayoutVersion] = useState(0);
  // A root with a comment can show a new text, such as a changed artifact, or the same text in new
  // nodes. Its ranges then go.
  const [textVersion, setTextVersion] = useState(0);

  useLayoutEffect(() => {
    void textVersion;
    const scan = scanPins({ roots, citations, opened, registry, sourceOf });
    showPendingPassages(
      layer,
      scan.targets.flatMap((target) => (target.kind === "pending" ? [target.range] : [])),
    );
    // A scan can find the opened passage in new nodes, so its mark moves to the new range.
    const openedTarget = scan.targets.find((target) => target.kind === "opened");
    if (openedTarget?.kind === "opened")
      showOpenedCitation(openedTarget.range, openedTarget.opened);
    setScan(scan);
  }, [citations, layer, opened, registry, roots, sourceOf, textVersion]);

  useLayoutEffect(() => () => showPendingPassages(layer, []), [layer]);

  // A new layout moves the pins. Their ranges stay.
  useLayoutEffect(() => {
    void layoutVersion;
    setPins(placePins(targets));
  }, [layoutVersion, targets]);

  // The comment of an opened citation shows at once. The user closes it like any other.
  // Only a new open opens the comment, so an edit of the comments does not open it again.
  const [openKey, setOpenKey] = useState(() =>
    opened === null ? null : openedPinKey(citations, opened),
  );
  const [shownOpened, setShownOpened] = useState(opened);
  if (opened !== shownOpened) {
    setShownOpened(opened);
    if (opened !== null) setOpenKey(openedPinKey(citations, opened));
  }

  // A click on a marked passage opens its comment, as a click on its pin does. A drag that
  // selects text does not.
  useEffect(() => {
    if (targets.length === 0) return;
    const open = (event: MouseEvent): void => {
      if (!document.getSelection()?.isCollapsed) return;
      const caret = caretAt(event.clientX, event.clientY);
      const target = caret
        ? targets.find((candidate) => candidate.range.isPointInRange(caret.node, caret.offset))
        : undefined;
      if (target) setOpenKey(target.key);
    };
    const listeners = new AbortController();
    for (const root of new Set(targets.map((target) => target.element))) {
      root.addEventListener("click", open, { signal: listeners.signal });
    }
    return () => listeners.abort();
  }, [targets]);

  // Only a root with a pin has pins to move.
  useLayoutEffect(() => {
    if (targets.length === 0) return;
    const observer = new ResizeObserver(() => setLayoutVersion((version) => version + 1));
    for (const root of new Set(targets.map((target) => target.element))) observer.observe(root);
    return () => observer.disconnect();
  }, [targets]);

  // A root can write the same text again in new nodes, such as when the code highlighter loads.
  // The browser then moves the ends of a range out of the removed nodes, so only the removed end
  // nodes show it. Only a root with a pin has ranges to find again.
  useLayoutEffect(() => {
    if (targets.length === 0) return;
    const observer = new MutationObserver(() => {
      const removed = targets.some(({ ends }) => !ends[0].isConnected || !ends[1].isConnected);
      if (removed) setTextVersion((version) => version + 1);
    });
    for (const root of new Set(targets.map((target) => target.element))) {
      observer.observe(root, { childList: true, subtree: true });
    }
    return () => observer.disconnect();
  }, [targets]);

  // Only a root with a comment has passages to find again in a new text.
  useLayoutEffect(() => {
    if (commentedRoots.size === 0) return;
    return registry.subscribeContent((key) => {
      if (commentedRoots.has(key)) setTextVersion((version) => version + 1);
    });
  }, [commentedRoots, registry]);

  return (
    <>
      {pins.map((pin) =>
        // oxlint-disable-next-line architecture/require-page-occluder -- A pin sits in the text of its passage, not over it. Its popover marks itself.
        createPortal(
          <PassagePin
            key={pin.key}
            place={pin.place}
            open={openKey === pin.key}
            onOpenChange={(open) => setOpenKey(open ? pin.key : null)}
            label={pin.kind === "opened" ? "Sent comment" : "Pending comment"}
          >
            {pin.kind === "pending" && ownerKey !== null ? (
              <PendingPassageCard ownerKey={ownerKey} citation={pin.citation} />
            ) : null}
            {pin.kind === "opened" ? (
              <FeedbackItemCard item={sentPassageItem(pin.opened.citation, AT_SOURCE)} />
            ) : null}
          </PassagePin>,
          pin.element,
          pin.key,
        ),
      )}
    </>
  );
}

/** A pending comment at its source. Only a chat with an owner has one, and a host connection. */
function PendingPassageCard({
  ownerKey,
  citation,
}: {
  ownerKey: string;
  citation: ChatCitation;
}): ReactElement {
  const { drafts } = useClientConnection();
  return (
    <FeedbackItemCard item={pendingPassageItem(citation, ownerKey, drafts.citations, AT_SOURCE)} />
  );
}

function PassagePin({
  place,
  open,
  onOpenChange,
  label,
  children,
}: {
  place: PinPlace;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${label}: show it`}
          className={cn(
            "absolute z-10 inline-flex items-center justify-center rounded-full bg-[var(--citation-accent)] text-background transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
          style={{ top: place.top, left: place.left, width: PIN_SIZE_PX, height: PIN_SIZE_PX }}
          data-testid="passage-comment-pin"
        >
          <MessageSquareText aria-hidden="true" className="size-2.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="bottom" className="w-96 max-w-[calc(100vw-2rem)] p-0">
        {children}
      </PopoverContent>
    </Popover>
  );
}
