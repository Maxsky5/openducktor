import { LoaderCircle, Play, X } from "lucide-react";
import { Fragment, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import type { AgentChatInterruptedTurnResumeModel } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import { INTERRUPTED_TURN_COPY } from "@openducktor/frontend-core/sessions/session-view/interrupted-turn-copy";
import {
  buildInterruptedTurnNotice,
  type InterruptedTurnDetail,
} from "@openducktor/frontend-core/sessions/session-view/interrupted-turn-notice";
import { AgentChatNoticeRow } from "./agent-chat-notice-row";
import { useInterruptedTurnClock } from "@openducktor/frontend-core/sessions/session-view/use-interrupted-turn-clock";
import { useUsageLimitAutoResumeCancel } from "@openducktor/frontend-core/sessions/session-view/use-usage-limit-auto-resume-cancel";

type AgentChatInterruptedTurnResumeProps = AgentChatInterruptedTurnResumeModel & {
  disabled: boolean;
};

export function AgentChatInterruptedTurnResume({
  isPending,
  error,
  disabled,
  onResume,
  usageLimit,
  autoResume,
  onCancelAutoResume,
}: AgentChatInterruptedTurnResumeProps): ReactElement {
  const now = useInterruptedTurnClock(usageLimit, autoResume);
  const autoResumeCancel = useUsageLimitAutoResumeCancel(autoResume, onCancelAutoResume);
  const notice = buildInterruptedTurnNotice({
    usageLimit,
    autoResume,
    isResuming: isPending,
    resumeError: error,
    now,
  });
  const shownError = notice.error ?? autoResumeCancel.error;

  return (
    <AgentChatNoticeRow
      title={notice.title}
      detail={<NoticeDetail detail={notice.detail} />}
      error={shownError}
    >
      {notice.canCancelAutoResume ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-8 gap-1.5"
          disabled={disabled || autoResumeCancel.isCanceling}
          onClick={autoResumeCancel.cancel}
        >
          {autoResumeCancel.isCanceling ? (
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <X className="size-3.5" aria-hidden="true" />
          )}
          {autoResumeCancel.isCanceling
            ? INTERRUPTED_TURN_COPY.canceling
            : INTERRUPTED_TURN_COPY.cancelAutoResume}
        </Button>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-8 gap-1.5"
        disabled={disabled || notice.isResuming}
        onClick={onResume}
      >
        {notice.isResuming ? (
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Play className="size-3.5" aria-hidden="true" />
        )}
        {notice.isResuming ? INTERRUPTED_TURN_COPY.resuming : INTERRUPTED_TURN_COPY.resume}
      </Button>
    </AgentChatNoticeRow>
  );
}

function NoticeDetail({ detail }: { detail: InterruptedTurnDetail }): ReactElement {
  return (
    <>
      {detail.map((part) => {
        // The pieces of one line differ, so their content is a stable key.
        switch (part.kind) {
          case "text":
            return <Fragment key={`text:${part.text}`}>{part.text}</Fragment>;
          case "time":
            return (
              <time key="time" dateTime={part.time.toISOString()}>
                {part.time.toLocaleString()}
              </time>
            );
          case "timer":
            return (
              <span key="timer" role="timer" aria-live="off">
                {part.text}
              </span>
            );
        }
      })}
    </>
  );
}
