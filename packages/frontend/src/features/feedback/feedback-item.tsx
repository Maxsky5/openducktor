import { LocateFixed } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { PendingCommentCard, SentCommentCard, useCommentEditing } from "./comment-card";
import { FeedbackChip } from "./feedback-chip";
import type { FeedbackKind } from "./feedback-kind";

/** The actions of a pending item. While it sends, it cannot change. */
type PendingActions = {
  sending: boolean;
  /** True when the comment cannot be empty, as a diff comment. */
  requiresText: boolean;
  update: (comment: string) => void;
  remove: () => void;
};

/** Show in source: `open` opens the item in its source, and calls `onUnavailable` when it is gone. */
type SourceLink = {
  open: (onUnavailable: () => void) => void;
  /** The notice when the source is gone. */
  unavailableNotice: string;
};

/**
 * One feedback item of any kind, as its chip and its comment card show it: a comment on a passage,
 * a diff comment, or a browser annotation.
 */
export type FeedbackItem = {
  kind: FeedbackKind;
  target: string;
  /** A second line under the target, such as the file and the diff. */
  subtitle: string | null;
  /** The text of the chip: the comment, or the quote of a passage without a comment. */
  chipText: string;
  comment: string;
  /** What the comment points at, such as the quote or the code lines, or null at its source. */
  details: ReactNode;
  /** The actions of a pending item, or null for a sent item, which is read-only. */
  pending: PendingActions | null;
  source: SourceLink | null;
};

/** A feedback item as a chip. The chip of a pending item removes it, except while it sends. */
export function FeedbackItemChip({ item }: { item: FeedbackItem }): ReactElement {
  const remove = item.pending && !item.pending.sending ? item.pending.remove : null;
  return (
    <FeedbackChip kind={item.kind} target={item.target} text={item.chipText} onRemove={remove}>
      <FeedbackItemCard item={item} />
    </FeedbackChip>
  );
}

/** The comment card of a feedback item in a popover. A pending item opens read-only, with Edit and Remove. */
export function FeedbackItemCard({ item }: { item: FeedbackItem }): ReactElement {
  const [unavailable, setUnavailable] = useState(false);
  const { source } = item;
  const actions = source ? (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="-ml-2 text-muted-foreground hover:text-foreground"
      onClick={() => {
        setUnavailable(false);
        source.open(() => setUnavailable(true));
      }}
    >
      <LocateFixed className="size-3.5" />
      Show in source
    </Button>
  ) : null;
  return (
    <>
      {item.pending ? (
        <PendingItemCard item={item} pending={item.pending} actions={actions} />
      ) : (
        <SentCommentCard
          kind={item.kind}
          target={item.target}
          subtitle={item.subtitle}
          details={item.details}
          comment={item.comment}
          actions={actions}
          surface="popover"
        />
      )}
      {source && unavailable ? (
        <p role="status" className="px-4 pb-4 text-xs text-warning-muted">
          {source.unavailableNotice}
        </p>
      ) : null}
    </>
  );
}

function PendingItemCard({
  item,
  pending,
  actions,
}: {
  item: FeedbackItem;
  pending: PendingActions;
  actions: ReactNode;
}): ReactElement {
  const { editing, startEditing } = useCommentEditing(item.comment, pending.update);
  return (
    <PendingCommentCard
      kind={item.kind}
      target={item.target}
      subtitle={item.subtitle}
      sending={pending.sending}
      details={item.details}
      comment={item.comment}
      editing={editing}
      requiresText={pending.requiresText}
      onEdit={startEditing}
      onRemove={pending.remove}
      actions={actions}
      surface="popover"
    />
  );
}
