import { Button } from "@/components/ui/button";
import { LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE } from "@openducktor/contracts";
import { ShortcutScope } from "@/features/shortcuts/shortcut-controls";
import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import {
  type AgentQueuedMessage,
  type AgentSessionUserMessagePart,
  isGoalSlashCommand,
} from "@openducktor/contracts";
import { CardIconButton } from "./agent-chat-card-icon-button";
import { AgentChatGoalChip } from "./agent-chat-goal-chip";
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  Clock3,
  LoaderCircle,
  Paperclip,
  Pause,
  Pencil,
  Trash2,
  Zap,
} from "lucide-react";
import {
  type CSSProperties,
  type FocusEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { CssPresenceList, useCssPresence } from "@/components/ui/css-presence";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { AgentChatMessageQueueAction } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type { QueuedMessageActionRun } from "@openducktor/frontend-core/sessions/send/use-queued-message-action-runs";
import { AgentChatAttachmentChip } from "./agent-chat-attachment-chip";
import { toTranscriptAttachment } from "@openducktor/frontend-core/drafts/agent-chat-attachments";
import {
  type QueuedMessage,
  readQueuedMessage,
} from "@openducktor/frontend-core/citations/queued-message-citations";
import {
  type QueuedMessageSteerContext,
  queuedMessageSteerBlockedReason,
} from "@openducktor/frontend-core/sessions/send/agent-chat-steering";
import { MessageModelMention } from "./agent-chat-model-mention";
import {
  renderUserMessagePullRequestChip,
  renderUserMessageReferenceChip,
} from "./agent-chat-user-message-reference-chip";
import {
  buildQueuedMessageContent,
  citationQuoteLine,
  isUserMessageReferencePart,
  type QueuedMessageContent,
  type UserMessageOrigin,
  QUEUED_AGENT_MESSAGE_SENDER_PREFIX,
  TOOLS_SENDER_NAME,
  userMessageOriginLabel,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-user-message-content";
import { SentFeedbackRow } from "@/features/feedback/sent-feedback-row";
import { AgentChatSessionChip } from "./agent-chat-session-chip";
import { AgentChatTerminalExcerptChip } from "./agent-chat-terminal-excerpt-chip";

export type QueuedMessageEntryAction = Exclude<AgentChatMessageQueueAction, { kind: "resume" }>;

/** A message in the stack. A message that the user edits leaves the stack for its edit card. */
export type StackedQueuedMessage = Exclude<AgentQueuedMessage, { state: "editing" }>;

type StackCssVariables = { "--queue-count": number };
type CardCssVariables = { "--queue-depth": number };

const stackStyle = (count: number): CSSProperties & StackCssVariables => ({
  "--queue-count": count,
});
const cardStyle = (depth: number): CSSProperties & CardCssVariables => ({
  "--queue-depth": depth,
});

/** A short rest opens the stack, so a pointer that only crosses it does not fan it out. */
const OPEN_DELAY_MS = 100;
/** A short grace keeps the stack open when the pointer slips past its edge. */
const CLOSE_DELAY_MS = 180;
/** Matches `--queue-close`: the whole messages stay until the cards have shrunk back. */
const SHRINK_MS = 250;

/**
 * Queued messages stacked on the top edge of the composer, newest in front. A closed stack shows
 * the start of the front message. A short hover or keyboard focus fans the stack out and shows
 * every message in full. The card under the pointer shows its actions.
 */
export function QueuedMessageStack({
  entries,
  isPaused,
  steerContext,
  runningActions,
  dismissAvailable,
  onAction,
}: {
  /** In delivery order: the first entry goes out first. */
  entries: readonly StackedQueuedMessage[];
  isPaused: boolean;
  steerContext: QueuedMessageSteerContext;
  /** The action that runs now for each message, by submission ID. */
  runningActions: ReadonlyMap<string, QueuedMessageActionRun>;
  dismissAvailable: boolean;
  onAction: (action: QueuedMessageEntryAction) => void;
}): ReactElement {
  const hover = useDelayedFlag(OPEN_DELAY_MS, CLOSE_DELAY_MS);
  const [hasKeyboardFocus, setKeyboardFocus] = useState(false);
  const [isDisclosed, setDisclosed] = useState(false);
  const listId = useId();
  const count = entries.length;
  const hasUnconfirmed = entries.some((entry) => entry.state === "acceptance_unknown");
  if (count === 0 && isDisclosed) setDisclosed(false);
  const isSpread = isDisclosed || hover.value || hasKeyboardFocus;
  const showsFull = useLingeringFlag(isSpread, SHRINK_MS);
  const onFocus = (event: FocusEvent<HTMLOListElement>): void => {
    if (event.target.matches(":focus-visible")) setKeyboardFocus(true);
  };
  const onBlur = (event: FocusEvent<HTMLOListElement>): void => {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
      setKeyboardFocus(false);
  };
  return (
    <>
      {count > 0 ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="mx-(--queue-stack-inset) hidden min-h-11 text-muted-foreground [@media(any-pointer:coarse)]:inline-flex"
          aria-controls={listId}
          aria-expanded={isSpread}
          onClick={() => setDisclosed((open) => !open)}
        >
          {count} queued
          <ChevronDown className={cn("size-3.5", isSpread && "rotate-180")} aria-hidden="true" />
        </Button>
      ) : null}
      <div
        className="queued-message-stack mx-(--queue-stack-inset)"
        data-count={count}
        data-spread={isSpread}
        data-paused={isPaused}
        style={stackStyle(count)}
      >
        {/*
         * The list grows upward over the transcript. Its box also covers the gaps between cards.
         * An empty list stays mounted, so the last card can shrink out.
         */}
        <ol
          id={listId}
          aria-label="Queued messages"
          aria-hidden={count === 0 ? true : undefined}
          className="queued-message-stack-list"
          onPointerEnter={(event) => {
            if (event.pointerType !== "touch") hover.raise();
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== "touch") hover.lower();
          }}
          onFocus={onFocus}
          onBlur={onBlur}
        >
          <CssPresenceList>
            {entries.map((entry, index) => (
              <QueuedMessageCard
                key={entry.submissionId}
                entry={entry}
                depth={count - 1 - index}
                count={count}
                isPaused={isPaused}
                showsFull={showsFull}
                // A closed stack shows only its newest message, so that card warns about an older one.
                warnsUnconfirmed={hasUnconfirmed && !showsFull && index === count - 1}
                steerContext={steerContext}
                isPending={runningActions.has(entry.submissionId)}
                dismissAvailable={dismissAvailable}
                onAction={onAction}
              />
            ))}
          </CssPresenceList>
        </ol>
      </div>
    </>
  );
}

/** A flag that turns on and off after a delay. A new change cancels the pending one. */
function useDelayedFlag(raiseDelayMs: number, lowerDelayMs: number) {
  const [value, setValue] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const schedule = useCallback((next: boolean, delayMs: number): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setValue(next);
    }, delayMs);
  }, []);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return {
    value,
    raise: () => schedule(true, raiseDelayMs),
    lower: () => schedule(false, lowerDelayMs),
  };
}

/** A flag that turns on at once and stays on for a while after its source turns off. */
function useLingeringFlag(source: boolean, lingerMs: number): boolean {
  const [lingers, setLingers] = useState(source);
  if (source && !lingers) setLingers(true);
  useEffect(() => {
    if (source) return;
    const timer = setTimeout(() => setLingers(false), lingerMs);
    return () => clearTimeout(timer);
  }, [source, lingerMs]);
  return source || lingers;
}

function QueuedMessageCard({
  entry,
  depth,
  count,
  isPaused,
  showsFull,
  warnsUnconfirmed,
  steerContext,
  isPending,
  dismissAvailable,
  onAction,
}: {
  entry: StackedQueuedMessage;
  /** 0 is the front card, the newest message. */
  depth: number;
  count: number;
  isPaused: boolean;
  /** The stack is open, or closes: the card shows its whole message. */
  showsFull: boolean;
  /** The card shows the warning of an unconfirmed message that the closed stack hides. */
  warnsUnconfirmed: boolean;
  steerContext: QueuedMessageSteerContext;
  isPending: boolean;
  dismissAvailable: boolean;
  onAction: (action: QueuedMessageEntryAction) => void;
}): ReactElement {
  const { presenceProps } = useCssPresence();
  const attachmentCount = entry.parts.filter((part) => part.kind === "attachment").length;
  const message = useMemo(() => readQueuedMessage(entry.parts), [entry.parts]);
  return (
    <li
      {...presenceProps}
      className="queued-message-card"
      data-depth={depth}
      data-buried={depth > 2}
      data-unconfirmed={entry.state === "acceptance_unknown"}
      aria-busy={
        isPending || entry.state === "sending" || entry.state === "steering" ? true : undefined
      }
      style={cardStyle(depth)}
    >
      {/* A dashed outline and muted text mark a message that the agent has not received yet. */}
      <div className="queued-message-card-surface flex items-start gap-2 rounded-xl border border-dashed border-input bg-chat-surface px-3 py-2 text-[13px] leading-5 text-muted-foreground shadow-xs">
        <div className="queued-message-card-content flex min-w-0 flex-1 items-start gap-2">
          <span className="flex h-5 shrink-0 items-center">
            <QueuedMessageGlyph entry={entry} isPaused={isPaused} warns={warnsUnconfirmed} />
          </span>
          <QueuedMessageBody
            message={message}
            showsFull={showsFull}
            unavailableAttachmentIds={entry.unavailableAttachmentIds}
          />
          {attachmentCount > 0 && !showsFull ? (
            <span
              className="inline-flex h-5 shrink-0 items-center gap-0.5 text-[11px]"
              aria-label={`${attachmentCount} ${attachmentCount === 1 ? "attachment" : "attachments"}`}
            >
              <Paperclip className="size-3" aria-hidden="true" />
              {attachmentCount}
            </span>
          ) : null}
        </div>
        <QueuedMessageTrailing
          entry={entry}
          count={count}
          isFront={depth === 0}
          steerBlockedReason={queuedMessageSteerBlockedReason(entry, steerContext)}
          isPending={isPending}
          dismissAvailable={dismissAvailable}
          onAction={onAction}
        />
      </div>
    </li>
  );
}

/** What happens to the message: it waits, it is on its way, or something needs the user. */
function QueuedMessageGlyph({
  entry,
  isPaused,
  warns,
}: {
  entry: AgentQueuedMessage;
  isPaused: boolean;
  warns: boolean;
}): ReactElement {
  const glyph = glyphFor(entry, isPaused, warns);
  if (!entry.error || entry.state === "acceptance_unknown") return glyph;
  // One line has no room for the error, so the glyph shows it on hover. Screen readers hear it.
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">{glyph}</span>
        </TooltipTrigger>
        <TooltipContent side="top" align="start" className="max-w-sm">
          {entry.error}
        </TooltipContent>
      </Tooltip>
      <span className="sr-only" role="alert">
        {entry.error}
      </span>
    </>
  );
}

const glyphFor = (entry: AgentQueuedMessage, isPaused: boolean, warns: boolean): ReactElement => {
  const className = "size-3.5 shrink-0";
  if (entry.state === "sending" || entry.state === "steering")
    return <LoaderCircle className={cn(className, "animate-spin")} aria-hidden="true" />;
  if (entry.state === "acceptance_unknown" || warns)
    return (
      <AlertTriangle
        className={cn(className, "text-amber-600 dark:text-amber-400")}
        aria-hidden="true"
      />
    );
  if (entry.error)
    return (
      <AlertCircle
        className={cn(className, "text-rose-600 dark:text-rose-400")}
        aria-hidden="true"
      />
    );
  const Glyph = isPaused ? Pause : Clock3;
  return <Glyph className={className} aria-hidden="true" />;
};

type QueuedMessageItem = QueuedMessageContent["items"][number];

/** Text, commands, and chips read as in the transcript, with the chips made small. */
const renderQueuedItem = (item: QueuedMessageItem): ReactElement => {
  if (item.kind === "text") return <span key={item.key}>{item.text}</span>;
  if (item.kind === "terminal_excerpt") {
    return (
      <AgentChatTerminalExcerptChip
        key={item.key}
        excerpt={item.excerpt}
        className="mx-0.5 h-5 align-middle"
      />
    );
  }
  if (item.kind === "session") {
    return (
      <AgentChatSessionChip
        key={item.key}
        address={item.session}
        title={item.title}
        className="h-5"
      />
    );
  }
  if (item.kind === "model")
    return <MessageModelMention compact key={item.key} target={item.target} />;
  if (item.kind === "pull_request") {
    return renderUserMessagePullRequestChip(item.pullRequest, item.key, "compact");
  }
  const { part } = item;
  if (isUserMessageReferencePart(part)) {
    return renderUserMessageReferenceChip(part, item.key, "compact");
  }
  if (isGoalSlashCommand(part.command)) {
    return <AgentChatGoalChip key={item.key} size="compact" />;
  }
  return <span key={item.key}>{`/${part.command.trigger}`}</span>;
};

/** Who sent a queued message that the user did not type: the sender session chip or a label. */
const QueuedMessageSender = ({ origin }: { origin: UserMessageOrigin }): ReactElement => {
  if (origin.kind === "automation") {
    return (
      <span data-testid="queued-message-sender" className="font-medium text-foreground">
        {`${userMessageOriginLabel(origin)}: `}
      </span>
    );
  }
  return (
    <span data-testid="queued-message-sender" className="mr-1 font-medium text-muted-foreground">
      {`${QUEUED_AGENT_MESSAGE_SENDER_PREFIX} `}
      {origin.kind === "session" && origin.session ? (
        <AgentChatSessionChip address={origin.session} title={origin.displayName} className="h-5" />
      ) : (
        <span className="text-foreground">
          {origin.kind === "session" ? origin.displayName : TOOLS_SENDER_NAME}
        </span>
      )}
    </span>
  );
};

/** The start of the message on one line, or the whole message with its attachments. */
function QueuedMessageBody({
  message,
  showsFull,
  unavailableAttachmentIds,
}: {
  message: QueuedMessage;
  showsFull: boolean;
  unavailableAttachmentIds?: string[] | undefined;
}): ReactElement {
  const { parts: messageParts, citations } = message;
  const unavailable = new Set(unavailableAttachmentIds);
  const { items, origin } = buildQueuedMessageContent(messageParts);
  const inline: ReactNode[] = items.map(renderQueuedItem);
  const attachmentParts = messageParts.filter(
    (part): part is Extract<AgentSessionUserMessagePart, { kind: "attachment" }> =>
      part.kind === "attachment",
  );
  return (
    <div className="min-w-0 flex-1">
      {/* A long message scrolls inside its card, so the open stack stays inside the chat. */}
      <p
        className={
          showsFull
            ? "max-h-30 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words"
            : "truncate"
        }
      >
        {origin ? <QueuedMessageSender origin={origin} /> : null}
        {inline.length > 0
          ? inline
          : (citationQuoteLine(citations) ??
            attachmentParts.map((part) => part.attachment.name).join(", "))}
      </p>
      {showsFull ? <SentFeedbackRow citations={citations} className="mt-1.5" /> : null}
      {showsFull && attachmentParts.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {attachmentParts.map((part) => (
            <AgentChatAttachmentChip
              key={part.attachment.id}
              variant="transcript"
              attachment={toTranscriptAttachment(part.attachment)}
              error={
                unavailable.has(part.attachment.id) ? LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE : null
              }
              className="w-32"
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

const DELIVERY_LABELS = {
  sending: "Sending…",
  steering: "Steering…",
  acceptance_unknown: "Delivery unknown",
} satisfies Record<Exclude<StackedQueuedMessage["state"], "queued">, string>;

/**
 * The count of the stack on the front card while it is closed, and the actions of the card under
 * the pointer when it is open. A message on its way shows its state, because nobody can change it.
 */
function QueuedMessageTrailing({
  entry,
  count,
  isFront,
  steerBlockedReason,
  isPending,
  dismissAvailable,
  onAction,
}: {
  entry: StackedQueuedMessage;
  count: number;
  isFront: boolean;
  steerBlockedReason: string | null;
  isPending: boolean;
  dismissAvailable: boolean;
  onAction: (action: QueuedMessageEntryAction) => void;
}): ReactElement {
  if (entry.state === "acceptance_unknown") {
    return (
      <div className="queued-message-unconfirmed flex shrink-0 items-center gap-1">
        <span className="text-[11px] font-medium">{DELIVERY_LABELS.acceptance_unknown}</span>
        {dismissAvailable ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={isPending}
            onClick={() => onAction({ kind: "dismiss", submissionId: entry.submissionId })}
          >
            Dismiss
          </Button>
        ) : (
          <span className="text-[11px]">Update the host to dismiss</span>
        )}
      </div>
    );
  }
  if (entry.state !== "queued") {
    return (
      <span className="queued-message-card-trailing h-5 shrink-0 text-[11px] font-medium">
        {DELIVERY_LABELS[entry.state]}
      </span>
    );
  }
  return (
    <div className="queued-message-card-trailing h-5 shrink-0">
      {isFront ? (
        <span className="queued-message-card-count text-[11px] font-medium" aria-hidden="true">
          {count > 1 ? `${count} queued` : "Queued"}
        </span>
      ) : null}
      <QueuedMessageActions
        entry={entry}
        steerBlockedReason={steerBlockedReason}
        isPending={isPending}
        onAction={onAction}
      />
    </div>
  );
}

function QueuedMessageActions({
  entry,
  steerBlockedReason,
  isPending,
  onAction,
}: {
  entry: AgentQueuedMessage;
  steerBlockedReason: string | null;
  isPending: boolean;
  onAction: (action: QueuedMessageEntryAction) => void;
}): ReactElement {
  const { submissionId } = entry;
  const reasonId = useId();
  const root = useRef<HTMLDivElement>(null);
  const shortcutOwner = useLocalShortcuts(
    root,
    [
      {
        id: "message-edit" as const,
        run: () => onAction({ kind: "begin_edit", submissionId }),
        disabledReason: isPending ? "A message action is pending." : null,
      },
      {
        id: "message-remove" as const,
        run: () => onAction({ kind: "remove", submissionId }),
        disabledReason: isPending ? "A message action is pending." : null,
      },
      {
        id: "message-steer" as const,
        run: () => onAction({ kind: "steer", submissionId }),
        disabledReason: isPending ? "A message action is pending." : steerBlockedReason,
      },
    ],
    ".queued-message-card",
  );
  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <div ref={root} className="queued-message-card-actions -my-0.5 flex items-center gap-0.5">
        <CardIconButton
          shortcutId="message-steer"
          label="Steer now"
          hint={steerBlockedReason ?? "Send this message to the running work now"}
          describedBy={steerBlockedReason ? reasonId : undefined}
          disabled={isPending || steerBlockedReason !== null}
          onClick={() => onAction({ kind: "steer", submissionId })}
        >
          <Zap className="size-3.5" aria-hidden="true" />
        </CardIconButton>
        {steerBlockedReason ? (
          <span id={reasonId} className="sr-only">
            {steerBlockedReason}
          </span>
        ) : null}
        <CardIconButton
          shortcutId="message-edit"
          label="Edit queued message"
          disabled={isPending}
          onClick={() => onAction({ kind: "begin_edit", submissionId })}
        >
          <Pencil className="size-3.5" aria-hidden="true" />
        </CardIconButton>
        <CardIconButton
          shortcutId="message-remove"
          label="Remove queued message"
          disabled={isPending}
          onClick={() => onAction({ kind: "remove", submissionId })}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
        </CardIconButton>
      </div>
    </ShortcutScope>
  );
}
