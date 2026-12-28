import type { SessionHistoryPaginationState } from "@openducktor/frontend-core/types/agent-orchestrator";
import { LoaderCircle, RefreshCcw } from "lucide-react";
import { memo, type ReactElement } from "react";
import { Button } from "@/components/ui/button";

/**
 * Top-of-transcript control shown when the host served a bounded page of session history.
 * Shows progress while an earlier page loads, an inline retry banner on failure, or a button to
 * load the next earlier page. Every state has the height of the button, so the messages keep their
 * place.
 */
export const AgentChatEarlierMessagesBar = memo(function AgentChatEarlierMessagesBar({
  pagination,
  onLoadEarlier,
}: {
  pagination: SessionHistoryPaginationState;
  onLoadEarlier: (() => void) | null;
}): ReactElement | null {
  if (pagination.loadingEarlier) {
    return (
      <div
        role="status"
        className="mb-3 flex h-8 items-center justify-center gap-2 text-xs text-muted-foreground"
      >
        <LoaderCircle
          aria-hidden="true"
          className="size-3.5 animate-spin motion-reduce:animate-none"
        />
        <span>Loading earlier messages…</span>
      </div>
    );
  }

  if (pagination.earlierError !== null) {
    return (
      <div
        role="alert"
        className="mx-auto mb-3 flex min-h-8 max-w-3xl items-center gap-3 rounded-lg border border-destructive-border bg-destructive-surface px-3 py-0.5 text-xs text-destructive-surface-foreground"
      >
        <span className="min-w-0 flex-1 break-words">{pagination.earlierError}</span>
        {onLoadEarlier ? (
          <Button type="button" size="xs" variant="outline" onClick={onLoadEarlier}>
            <RefreshCcw aria-hidden="true" className="size-3" />
            Retry
          </Button>
        ) : null}
      </div>
    );
  }

  if (!pagination.hasEarlier || onLoadEarlier === null) {
    return null;
  }

  return (
    <div className="mb-3 flex justify-center">
      <Button type="button" size="sm" variant="outline" onClick={onLoadEarlier}>
        Load earlier messages
      </Button>
    </div>
  );
});
